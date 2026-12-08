import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { Boton, useToast } from '../../components/ui';
import type { RespuestaAutomatica } from '../../lib/tipos';

// Escribirle a un número que todavía no tiene chat (SígueloCRM): eliges desde qué número, escribes tu
// mensaje y, si quieres, le mandas también una respuesta automática del bot (por ejemplo la bienvenida),
// como si el cliente te hubiera escrito. Después se abre el chat.

type LineaCorta = { id: string; nombre: string; estado: string };

// 8 dígitos que empiezan con 6 o 7: un celular de Bolivia (se le agrega 591).
export function numeroDeChat(crudo: string): string {
  const d = crudo.replace(/\D/g, '');
  return /^[67]\d{7}$/.test(d) ? `591${d}` : d;
}

const esBienvenida = (r: RespuestaAutomatica) => r.disparador === 'primer_mensaje' || r.disparador === 'primer_mensaje_del_dia';

export default function NuevoChat({
  lineas,
  reglasDe,
  onCerrar,
  onListo,
}: {
  lineas: LineaCorta[];
  reglasDe: (lineaId: string) => RespuestaAutomatica[];
  onCerrar: () => void;
  onListo: (telefono: string) => void;
}) {
  const toast = useToast();
  const conectadas = lineas.filter((l) => l.estado === 'activo');
  const [numero, setNumero] = useState('');
  const [lineaId, setLineaId] = useState(conectadas[0]?.id ?? '');
  const [texto, setTexto] = useState('');
  const reglas = useMemo(() => (lineaId ? reglasDe(lineaId) : []), [lineaId, reglasDe]);
  const [bot, setBot] = useState<string>(() => (lineaId ? reglasDe(lineaId).find(esBienvenida)?.id ?? '' : ''));
  const [enviando, setEnviando] = useState(false);

  const cambiarLinea = (id: string) => {
    setLineaId(id);
    // La bienvenida de ese número (las reglas pueden ser de un negocio).
    setBot(reglasDe(id).find(esBienvenida)?.id ?? '');
  };

  const enviar = async () => {
    const telefono = numeroDeChat(numero);
    if (telefono.length < 10) return toast('Escribe el número con código de país (o los 8 dígitos de un celular de Bolivia).', 'error');
    if (!lineaId) return toast('Elige desde qué número escribirle.', 'error');
    if (!texto.trim() && !bot) return toast('Escribe un mensaje o elige una respuesta automática.', 'error');
    setEnviando(true);
    const fallo = (e: unknown) => ({ ok: false, data: null, error: (e as Error)?.message || 'No hay conexión con el servidor.' });
    if (texto.trim()) {
      const r = await llamarBackend('/enviar', { telefono, linea_id: lineaId, tipo: 'texto', texto: texto.trim() }).catch(fallo);
      if (!r.ok) {
        setEnviando(false);
        return toast(r.error || 'No se pudo enviar el mensaje.', 'error');
      }
    }
    if (bot) {
      const r = await llamarBackend(`/respuestas-automaticas/${bot}/disparar`, { telefono, linea_id: lineaId }).catch(fallo);
      if (!r.ok) {
        setEnviando(false);
        return toast(r.error || 'No se pudo mandar la respuesta automática.', 'error');
      }
    }
    setEnviando(false);
    toast('Listo: se lo mandé. Abriendo el chat…', 'ok');
    onListo(telefono);
  };

  return (
    <>
      <div className="fixed inset-0 z-40" style={{ backgroundColor: 'rgba(16,24,40,.35)' }} onClick={onCerrar} />
      <div
        role="dialog"
        aria-label="Escribir a un número"
        className="fixed z-50 left-1/2 top-[12vh] -translate-x-1/2 w-[min(440px,calc(100vw-32px))] rounded-xl p-4 flex flex-col gap-3"
        style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--line)', boxShadow: '0 12px 32px rgba(16,24,40,.2)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[15px] font-bold" style={{ color: 'var(--fg)' }}>Escribir a un número</span>
          <Boton tamano="sm" variante="fantasma" icono={X} onClick={onCerrar} aria-label="Cerrar" />
        </div>
        <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: 'var(--fg-2)' }}>
          Número del cliente
          <input
            value={numero}
            onChange={(e) => setNumero(e.target.value)}
            inputMode="tel"
            placeholder="70000000 o 59170000000"
            autoFocus
            className="rounded-lg px-3 py-2 text-[13.5px] font-normal outline-none"
            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--fg)' }}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: 'var(--fg-2)' }}>
          Desde qué número
          <select
            value={lineaId}
            onChange={(e) => cambiarLinea(e.target.value)}
            className="rounded-lg px-3 py-2 text-[13.5px] font-normal outline-none"
            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--fg)' }}
          >
            {!conectadas.length && <option value="">Ningún número conectado</option>}
            {conectadas.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: 'var(--fg-2)' }}>
          Tu mensaje (opcional)
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            rows={3}
            placeholder="Hola, te escribo de…"
            className="rounded-lg px-3 py-2 text-[13.5px] font-normal outline-none resize-y"
            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--fg)' }}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: 'var(--fg-2)' }}>
          Mandar también una respuesta automática
          <select
            value={bot}
            onChange={(e) => setBot(e.target.value)}
            className="rounded-lg px-3 py-2 text-[13.5px] font-normal outline-none"
            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--fg)' }}
          >
            <option value="">No, solo mi mensaje</option>
            {reglas.map((r) => (
              <option key={r.id} value={r.id}>
                {r.nombre || `"${r.palabra_clave}"`}
                {esBienvenida(r) ? ' (bienvenida)' : ''}
              </option>
            ))}
          </select>
          <span className="font-normal text-[11.5px]" style={{ color: 'var(--fg-3)' }}>
            Sale después de tu mensaje, igual que si el cliente te hubiera escrito. Escríbele solo a quien te dio su número: así cuidas tu WhatsApp.
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Boton tamano="sm" onClick={onCerrar}>Cancelar</Boton>
          <Boton tamano="sm" variante="primario" disabled={enviando || !conectadas.length} onClick={enviar}>
            {enviando ? 'Enviando…' : 'Enviar'}
          </Boton>
        </div>
      </div>
    </>
  );
}
