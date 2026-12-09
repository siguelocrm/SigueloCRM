import { useEffect, useState } from 'react';
import { Copy, KeyRound, Trash2 } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { BORDE, SOMBRA_CARD, TEXTO_PRIMARIO, TEXTO_SECUNDARIO, TEXTO_TERCIARIO } from '../../lib/tema';
import { Boton, useToast } from '../../components/ui';

// Conectar el CRM con Claude (claude.ai → Conectores → conector personalizado): la dirección y la clave.
// La clave se ve una sola vez; se puede desactivar cuando quieras.

type Clave = { id: string; nombre: string; pista: string; creado_en: string; usado_en: string | null };

const fecha = (iso: string | null) => (iso ? new Intl.DateTimeFormat('es', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : 'nunca');

export default function ConectarClaude() {
  const toast = useToast();
  const [claves, setClaves] = useState<Clave[] | null>(null);
  const [nueva, setNueva] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);
  const direccion = `${window.location.origin}/mcp`;

  const cargar = async () => {
    const r = await llamarBackend('/siguelo/claude/claves', null, 'GET').catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    if (r.ok) setClaves(r.data.claves);
    else {
      setClaves([]);
      toast(r.error || 'No se pudieron leer las claves.', 'error');
    }
  };
  useEffect(() => {
    void cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const crear = async () => {
    setCreando(true);
    const r = await llamarBackend('/siguelo/claude/claves', { nombre: 'Claude' }).catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    setCreando(false);
    if (!r.ok) return toast(r.error || 'No se pudo crear la clave.', 'error');
    setNueva(r.data.clave);
    void cargar();
  };

  const borrar = async (c: Clave) => {
    if (!window.confirm(`¿Desactivar la clave que termina en …${c.pista}? Claude deja de poder usar el CRM con ella.`)) return;
    const r = await llamarBackend(`/siguelo/claude/claves/${c.id}`, null, 'DELETE').catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    if (!r.ok) return toast(r.error || 'No se pudo desactivar.', 'error');
    void cargar();
  };

  const copiar = (t: string) => navigator.clipboard?.writeText(t).then(() => toast('Copiado', 'ok')).catch(() => undefined);

  const Fila = ({ titulo, valor, secreto }: { titulo: string; valor: string; secreto?: boolean }) => (
    <div className="flex flex-col gap-1">
      <span className="text-[12px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>{titulo}</span>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 rounded-lg px-2.5 py-2 text-[12.5px] break-all" style={{ backgroundColor: 'var(--surface-2)', color: TEXTO_PRIMARIO, border: secreto ? '1px solid var(--warn)' : `1px solid ${BORDE}` }}>{valor}</code>
        <Boton tamano="sm" icono={Copy} onClick={() => copiar(valor)}>Copiar</Boton>
      </div>
    </div>
  );

  return (
    <div className="rounded-2xl p-5 flex flex-col gap-3.5 max-w-xl" style={{ backgroundColor: 'var(--surface)', border: `1px solid ${BORDE}`, boxShadow: SOMBRA_CARD }}>
      <span className="text-[15px] font-bold tracking-tight" style={{ color: TEXTO_PRIMARIO }}>Conectar con Claude</span>
      <p className="m-0 text-[12.5px] leading-relaxed" style={{ color: TEXTO_SECUNDARIO }}>
        Para pedirle a Claude (claude.ai) lo que harías en el CRM: masivos, preguntas pendientes, buscar clientes y leer sus chats, escribirles, cambiarlos de etapa, revisar comprobantes e inscritos, ver cómo va cada número, respuestas rápidas, bot y la configuración. Los masivos que crea Claude quedan <b>en pausa</b> hasta que le confirmes, y desde Claude no se borra nada.
      </p>
      <ol className="m-0 pl-5 text-[12.5px] leading-relaxed flex flex-col gap-1" style={{ color: TEXTO_SECUNDARIO }}>
        <li>Crea una clave aquí abajo y cópiala (solo se ve una vez).</li>
        <li>En Claude: <b>Personalizar → Conectores → “+” → Agregar conector personalizado</b>.</li>
        <li>Nombre: <b>SígueloCRM</b>. Dirección: la de abajo.</li>
        <li>En la forma de conectarse elige <b>encabezados</b> (no OAuth) y agrega <b>Authorization</b> con el valor <b>Bearer</b> y tu clave. Si no te deja poner encabezados, usa la dirección con la clave al final.</li>
      </ol>
      <Fila titulo="Dirección del conector" valor={direccion} />
      {nueva && (
        <div className="flex flex-col gap-2 rounded-xl p-3" style={{ backgroundColor: 'var(--warn-soft)' }}>
          <span className="text-[12.5px] font-semibold" style={{ color: TEXTO_PRIMARIO }}>Tu clave nueva. Cópiala ahora: no se vuelve a mostrar. No la compartas: con ella se pueden mandar masivos.</span>
          <Fila titulo="Encabezado Authorization (valor)" valor={`Bearer ${nueva}`} secreto />
          <Fila titulo="O la dirección con la clave (si no hay encabezados)" valor={`${direccion}/${nueva}`} secreto />
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>Tus claves</span>
        {claves === null ? (
          <span className="text-[12.5px]" style={{ color: TEXTO_TERCIARIO }}>Cargando…</span>
        ) : claves.length === 0 ? (
          <span className="text-[12.5px]" style={{ color: TEXTO_TERCIARIO }}>Todavía no creaste ninguna.</span>
        ) : (
          claves.map((c) => (
            <div key={c.id} className="flex items-center gap-2 text-[12.5px] rounded-lg px-2.5 py-1.5" style={{ border: `1px solid ${BORDE}`, color: TEXTO_SECUNDARIO }}>
              <KeyRound size={14} />
              <span className="flex-1 min-w-0">
                <b style={{ color: TEXTO_PRIMARIO }}>…{c.pista}</b> · creada {fecha(c.creado_en)} · último uso: {fecha(c.usado_en)}
              </span>
              <button type="button" title="Desactivar" aria-label="Desactivar la clave" onClick={() => borrar(c)} style={{ color: 'var(--bad)' }}>
                <Trash2 size={15} />
              </button>
            </div>
          ))
        )}
      </div>
      <Boton variante="primario" icono={KeyRound} onClick={crear} disabled={creando} className="self-start">{creando ? 'Creando…' : 'Crear clave para Claude'}</Boton>
    </div>
  );
}
