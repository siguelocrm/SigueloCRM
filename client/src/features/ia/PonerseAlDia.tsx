import { useCallback, useEffect, useState } from 'react';
import { MessageSquareReply, Square } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { TEXTO_PRIMARIO, TEXTO_SECUNDARIO, TEXTO_TERCIARIO } from '../../lib/tema';
import { Boton, Tarjeta, useToast } from '../../components/ui';
import { claseCampo, estiloCampo } from '../seguimiento/estilos';

// "Ponerse al día" (server/src/siguelo/ia/alDia.ts): cuando un número estuvo desconectado o
// restringido por WhatsApp, los mensajes que llegaron mientras tanto tienen más de 2 horas y la IA
// no los responde sola. Aquí ves cuántos chats quedaron sin respuesta en cada número (4 a 30 días) y
// la IA los responde despacio: cada número con su propia fila, a la vez, de 45 a 90 s entre chat y chat.

type Historial = { vinculado: string | null; lotes: number; recibidos: number; enVentana: number; guardados: number; yaEstaban: number; sinTexto: number; errores: number; primerError: string | null; procesando: boolean; hechos: number; ultimo: string | null };
type Apartados = { perdida: number; apagada: number; revisados: number; en_camino: number };
type Numero = { id: string; nombre: string; pendientes: number; apartados?: Apartados | null; conectado?: boolean; historial?: Historial | null };

// Cuántos días para atrás revisa (el servidor acepta hasta 30).
const OPCIONES_DIAS = [4, 7, 15, 30];
// Por qué un chat que en la Bandeja sale "sin responder" no está en la lista.
function textoApartados(a: Apartados): string {
  const partes = [
    a.revisados && `${a.revisados} que la IA ya revisó y no vio qué responder (vuelven si el cliente escribe otra vez)`,
    a.perdida && `${a.perdida} en "Venta perdida"`,
    a.apagada && `${a.apagada} con la IA apagada en ese chat`,
    a.en_camino && `${a.en_camino} con una respuesta de la IA esperando salir o tu aprobación`,
  ].filter(Boolean);
  return partes.join(', ');
}

const hora = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : '');
// Qué pasó con el historial que WhatsApp manda al vincular el número (para saber si trajo lo atrasado).
function textoHistorial(h: Historial): string {
  if (!h.lotes) {
    const min = h.vinculado ? (Date.now() - new Date(h.vinculado).getTime()) / 60_000 : 0;
    return min < 5
      ? `Vinculado a las ${hora(h.vinculado)}: esperando el historial de WhatsApp (suele tardar 1 a 3 minutos)…`
      : `Vinculado a las ${hora(h.vinculado)}, pero WhatsApp no mandó historial.`;
  }
  if (h.procesando) return `Trayendo el historial: ${h.hechos} de ${h.enVentana} mensajes de los últimos 4 días…`;
  return `Historial de las ${hora(h.ultimo)}: llegaron ${h.recibidos} mensajes, ${h.enVentana} de los últimos 4 días; ${h.guardados} nuevos guardados, ${h.yaEstaban} ya estaban${h.sinTexto ? `, ${h.sinTexto} sin texto (reacciones, borrados…)` : ''}${h.errores ? `, ${h.errores} con error (${h.primerError})` : ''}.`;
}
type Progreso = { linea_id: string; numero: string; total: number; hechos: number; respondidos: number; activo: boolean; ultimo: string };

export default function PonerseAlDia() {
  const toast = useToast();
  const [numeros, setNumeros] = useState<Numero[] | null>(null);
  const [progreso, setProgreso] = useState<Progreso[]>([]);
  const [revisando, setRevisando] = useState(false);
  const [dias, setDias] = useState(4);
  // Los días con los que se contó la lista que estás viendo ("responder" usa los mismos).
  const [diasLista, setDiasLista] = useState(4);

  const revisar = useCallback(async () => {
    setRevisando(true);
    const r = await llamarBackend('/siguelo/ia/al-dia/revisar', { dias }).catch(() => ({ ok: false, data: null, error: 'No hay conexión con el servidor del CRM.' }));
    setRevisando(false);
    if (!r.ok) return toast(r.error || 'No se pudo revisar.', 'error');
    setNumeros(r.data.numeros);
    setDiasLista(r.data.dias ?? dias);
    setProgreso(r.data.progreso ?? []);
  }, [toast, dias]);

  const activos = progreso.filter((p) => p.activo);
  const hayActivos = activos.length > 0;
  const actualizar = useCallback(async () => {
    const r = await llamarBackend('/siguelo/ia/al-dia', {}, 'GET').catch(() => null);
    if (r?.ok) setProgreso(r.data.progreso ?? []);
  }, []);

  // Mientras responde, se actualiza cada 10 s. Al abrir la página, si ya estaba respondiendo, se ve.
  useEffect(() => {
    actualizar();
  }, [actualizar]);
  useEffect(() => {
    if (!hayActivos) return;
    const t = setInterval(actualizar, 10_000);
    return () => clearInterval(t);
  }, [hayActivos, actualizar]);

  const corriendo = (id: string) => activos.some((p) => p.linea_id === id);
  const empezar = async (n: Numero | null) => {
    const lista = (numeros || []).filter((x) => x.pendientes > 0 && !corriendo(x.id) && (!n || x.id === n.id));
    const cuantos = lista.reduce((a, x) => a + x.pendientes, 0);
    const mayor = Math.max(0, ...lista.map((x) => x.pendientes));
    const minutos = Math.ceil((mayor * 70) / 60);
    const texto = lista.length > 1 ? `${cuantos} chats de ${lista.length} números (cada número con su propia fila, a la vez)` : `${cuantos} ${cuantos === 1 ? 'chat' : 'chats'}${n ? ` de ${n.nombre}` : ''}`;
    if (!window.confirm(`La IA va a leer y responder ${texto}, uno por uno en cada número (tarda unos ${minutos} min). Solo responde a quien te escribió y no le contestaron. ¿Seguimos?`)) return;
    const r = await llamarBackend('/siguelo/ia/al-dia', { linea_id: n?.id ?? null, dias: diasLista });
    if (!r.ok) return toast(r.error || 'No se pudo empezar.', 'error');
    toast(r.data.mensaje, 'ok');
    actualizar();
  };

  const detener = async (lineaId: string | null) => {
    await llamarBackend('/siguelo/ia/al-dia/detener', { linea_id: lineaId });
    setProgreso((ps) => ps.map((p) => (!lineaId || p.linea_id === lineaId ? { ...p, activo: false } : p)));
    toast('Listo: no responde más chats pendientes' + (lineaId ? ' en ese número.' : '.'), 'ok');
  };

  const total = (numeros || []).reduce((a, x) => a + x.pendientes, 0);

  return (
    <Tarjeta className="px-4 py-3 flex flex-col gap-2.5">
      <div className="flex items-center gap-3 flex-wrap">
        <MessageSquareReply size={18} color="var(--accent)" className="shrink-0" />
        <div className="flex-1 min-w-[200px]">
          <div className="text-[13.5px] font-semibold" style={{ color: TEXTO_PRIMARIO }}>Chats que quedaron sin respuesta</div>
          <div className="text-[12px]" style={{ color: TEXTO_TERCIARIO }}>
            Si un número estuvo desconectado o restringido, la IA no responde sola los mensajes de hace más de 2 horas. Elige cuántos días para atrás revisar y los responde despacio: cada número con su propia fila, a la vez.
          </div>
        </div>
        <select value={dias} onChange={(e) => setDias(Number(e.target.value))} disabled={revisando} className={`${claseCampo} text-[12.5px]`} style={{ ...estiloCampo, height: 32 }} aria-label="Cuántos días para atrás">
          {OPCIONES_DIAS.map((d) => (
            <option key={d} value={d}>
              Últimos {d} días
            </option>
          ))}
        </select>
        <Boton tamano="sm" onClick={revisar} disabled={revisando}>
          {revisando ? 'Revisando…' : numeros ? 'Revisar de nuevo' : 'Revisar'}
        </Boton>
        {activos.length > 1 && <Boton tamano="sm" variante="peligro" icono={Square} onClick={() => detener(null)}>Detener todo</Boton>}
      </div>

      {activos.map((p) => (
        <div key={p.linea_id} className="flex items-center gap-3 flex-wrap rounded-lg px-3 py-2" style={{ backgroundColor: 'var(--surface-2)' }}>
          <span className="text-[12.5px] flex-1 min-w-[200px]" style={{ color: TEXTO_SECUNDARIO }}>
            <b style={{ color: TEXTO_PRIMARIO }}>
              {p.numero}: {p.hechos} de {p.total}
            </b>
            {' · '}
            {p.respondidos} {p.respondidos === 1 ? 'respondido' : 'respondidos'}
            {p.ultimo && <span className="block text-[11.5px] truncate" style={{ color: TEXTO_TERCIARIO }}>Último: {p.ultimo}</span>}
          </span>
          <Boton tamano="sm" variante="peligro" icono={Square} onClick={() => detener(p.linea_id)}>Detener</Boton>
        </div>
      ))}
      {progreso
        .filter((p) => !p.activo && p.hechos > 0)
        .map((p) => (
          <span key={p.linea_id} className="text-[12px]" style={{ color: TEXTO_SECUNDARIO }}>
            {p.numero}: leyó {p.hechos} de {p.total} y respondió {p.respondidos}. Los que no respondió tienen su motivo en IA → Resumen.
          </span>
        ))}

      {(numeros || [])
        .filter((n) => n.conectado === false)
        .map((n) => (
          <span key={n.id} className="text-[12px] rounded-lg px-3 py-2" style={{ color: 'var(--warn)', backgroundColor: 'var(--surface-2)' }}>
            <b>{n.nombre} está desconectado del CRM.</b> Lo que te escriban mientras tanto solo está en tu teléfono. Al volver a conectarlo (aunque sea con un QR nuevo), el CRM trae los mensajes de los últimos 4 días y aparecen aquí.
          </span>
        ))}
      {(numeros || [])
        .filter((n) => n.historial)
        .map((n) => (
          <span key={`h-${n.id}`} className="text-[12px]" style={{ color: n.historial!.errores || (n.historial!.lotes === 0 && !n.historial!.procesando) ? 'var(--warn)' : TEXTO_SECUNDARIO }}>
            <b>{n.nombre}:</b> {textoHistorial(n.historial!)}
          </span>
        ))}
      {numeros && (
        total === 0 ? (
          <span className="text-[12.5px]" style={{ color: TEXTO_SECUNDARIO }}>No hay chats esperando respuesta en los últimos {diasLista} días.</span>
        ) : (
          <div className="flex flex-wrap gap-2">
            {numeros.filter((n) => n.pendientes > 0).map((n) => (
              <Boton key={n.id} tamano="sm" disabled={corriendo(n.id)} onClick={() => empezar(n)}>
                {n.nombre}: {corriendo(n.id) ? 'respondiendo…' : `responder ${n.pendientes}`}
              </Boton>
            ))}
            {numeros.filter((n) => n.pendientes > 0 && !corriendo(n.id)).length > 1 && (
              <Boton tamano="sm" variante="primario" onClick={() => empezar(null)}>Todos a la vez ({total})</Boton>
            )}
          </div>
        )
      )}
      {(numeros || [])
        .filter((n) => n.apartados && textoApartados(n.apartados))
        .map((n) => (
          <span key={`a-${n.id}`} className="text-[12px]" style={{ color: TEXTO_TERCIARIO }}>
            <b>{n.nombre}</b> también tiene, sin responder pero fuera de la lista: {textoApartados(n.apartados!)}.
          </span>
        ))}
      {numeros && (
        <span className="text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>
          En la Bandeja, "sin responder" cuenta todos los chats donde el cliente escribió último, de cualquier fecha. Aquí solo los de los últimos {diasLista} días: para ver más, elige más días y vuelve a revisar.
        </span>
      )}
    </Tarjeta>
  );
}
