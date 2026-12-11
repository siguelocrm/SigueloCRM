import { useCallback, useEffect, useState } from 'react';
import { Megaphone, Plus, Trash2 } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { BORDE, SOMBRA_CARD, TEAL, TEXTO_PRIMARIO, TEXTO_SECUNDARIO, TEXTO_TERCIARIO } from '../../lib/tema';
import { Boton, useToast } from '../../components/ui';
import { claseCampo, estiloCampo } from '../seguimiento/estilos';

// Reportes → Anuncios: cuántos clientes llegaron por anuncios a cada número (Facebook, Instagram, TikTok),
// y tus frases del anuncio (el mensaje que el anuncio deja escrito) para reconocerlos.

const REDES = ['Facebook Ads', 'Instagram Ads', 'TikTok Ads', 'QR / banner'] as const;
type Frase = { texto: string; red: (typeof REDES)[number] };
type Numero = { linea_id: string; numero: string; chats_nuevos: number; de_anuncios: number; por_red: Record<string, number>; ganados: number };
type Reporte = { total: number; por_red: Record<string, number>; numeros: Numero[]; anuncios: { anuncio: string; red: string; chats: number }[]; frases: Frase[]; comunes?: string[] };

const DIA = 86_400_000;
const PERIODOS = [
  { id: '7', nombre: 'Últimos 7 días' },
  { id: '30', nombre: 'Últimos 30 días' },
  { id: 'mes', nombre: 'Este mes' },
  { id: 'pasado', nombre: 'Mes pasado' },
] as const;
type Periodo = (typeof PERIODOS)[number]['id'];

function rango(p: Periodo): { desde: string; hasta: string } {
  const ahora = new Date();
  if (p === 'mes') return { desde: new Date(ahora.getFullYear(), ahora.getMonth(), 1).toISOString(), hasta: ahora.toISOString() };
  if (p === 'pasado') return { desde: new Date(ahora.getFullYear(), ahora.getMonth() - 1, 1).toISOString(), hasta: new Date(ahora.getFullYear(), ahora.getMonth(), 1).toISOString() };
  return { desde: new Date(ahora.getTime() - Number(p) * DIA).toISOString(), hasta: ahora.toISOString() };
}

const tarjeta = { backgroundColor: 'var(--surface)', border: `1px solid ${BORDE}`, boxShadow: SOMBRA_CARD };
const mono = { fontFamily: 'var(--fuente-mono)' };

export default function ReporteAnuncios() {
  const toast = useToast();
  const [periodo, setPeriodo] = useState<Periodo>('30');
  const [datos, setDatos] = useState<Reporte | null>(null);
  const [error, setError] = useState('');
  const [frases, setFrases] = useState<Frase[]>([]);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    const { desde, hasta } = rango(periodo);
    const r = await llamarBackend(`/siguelo/anuncios?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`, null, 'GET').catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    if (!r.ok) return setError(r.error || 'No se pudo cargar.');
    setError('');
    setDatos(r.data);
    setFrases((r.data?.frases as Frase[]) || []);
  }, [periodo]);

  useEffect(() => { cargar(); }, [cargar]);

  const guardar = async () => {
    setGuardando(true);
    const r = await llamarBackend('/siguelo/anuncios/frases', { frases: frases.filter((f) => f.texto.trim()) }).catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    setGuardando(false);
    if (!r.ok) return toast(r.error || 'No se pudo guardar.', 'error');
    toast(r.data?.anteriores ? `Guardado. Además encontré ${r.data.anteriores} chats de los últimos 90 días que empezaron con esas frases.` : 'Frases guardadas.', 'ok');
    cargar();
  };

  const redes = REDES.filter((r) => datos?.numeros.some((n) => n.por_red[r]));
  const totalNuevos = datos?.numeros.reduce((s, n) => s + n.chats_nuevos, 0) ?? 0;
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        {PERIODOS.map((p) => (
          <button
            key={p.id}
            onClick={() => setPeriodo(p.id)}
            className="text-[12px] font-semibold rounded-lg px-2.5 py-1"
            style={periodo === p.id ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' } : { backgroundColor: 'var(--surface)', color: TEXTO_SECUNDARIO, border: `1px solid ${BORDE}` }}
          >
            {p.nombre}
          </button>
        ))}
      </div>

      {error && <div className="text-[13px]" style={{ color: 'var(--bad)' }}>{error}</div>}

      {datos && (
        <div className="rounded-2xl overflow-hidden" style={tarjeta}>
          <div className="px-5 py-4 flex flex-wrap items-baseline gap-x-3 gap-y-1" style={{ borderBottom: `1px solid ${BORDE}` }}>
            <span className="text-[15px] font-bold tracking-tight" style={{ color: TEXTO_PRIMARIO }}>Clientes que llegaron por anuncios y QR</span>
            <span className="text-[12.5px]" style={{ color: TEXTO_TERCIARIO }}>
              {datos.total} de {totalNuevos} chats nuevos ({pct(datos.total, totalNuevos)})
              {Object.entries(datos.por_red).map(([r, n]) => ` · ${r}: ${n}`).join('')}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-[11px] font-bold tracking-wide uppercase" style={{ color: TEXTO_TERCIARIO, borderBottom: `1px solid ${BORDE}` }}>
                  <th className="text-left px-5 py-2.5">Número</th>
                  <th className="text-right px-3 py-2.5">Chats nuevos</th>
                  <th className="text-right px-3 py-2.5">De anuncios y QR</th>
                  {redes.map((r) => <th key={r} className="text-right px-3 py-2.5 whitespace-nowrap">{r.replace(' Ads', '')}</th>)}
                  <th className="text-right px-5 py-2.5">Compraron</th>
                </tr>
              </thead>
              <tbody>
                {datos.numeros.map((n) => (
                  <tr key={n.linea_id} style={{ borderBottom: '1px solid var(--line)' }}>
                    <td className="px-5 py-2.5 font-medium" style={{ color: TEXTO_PRIMARIO }}>{n.numero}</td>
                    <td className="text-right px-3 py-2.5" style={mono}>{n.chats_nuevos}</td>
                    <td className="text-right px-3 py-2.5 font-bold whitespace-nowrap" style={{ ...mono, color: TEAL }}>{n.de_anuncios} <span className="font-normal text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>{pct(n.de_anuncios, n.chats_nuevos)}</span></td>
                    {redes.map((r) => <td key={r} className="text-right px-3 py-2.5" style={mono}>{n.por_red[r] ?? 0}</td>)}
                    <td className="text-right px-5 py-2.5" style={mono}>{n.ganados}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-3 text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>
            "De anuncios" cuenta cada chat una vez en el período. "Compraron": de esos, los que ya tienen una venta ganada.
          </div>
        </div>
      )}

      {datos && datos.anuncios.length > 0 && (
        <div className="rounded-2xl p-5 flex flex-col gap-3" style={tarjeta}>
          <span className="text-[15px] font-bold tracking-tight" style={{ color: TEXTO_PRIMARIO }}>Anuncios y QR que más chats trajeron</span>
          {datos.anuncios.map((a) => (
            <div key={`${a.red}|${a.anuncio}`} className="flex items-baseline gap-2">
              <span className="flex-1 min-w-0 truncate text-[13px]" style={{ color: 'var(--fg)' }}>{a.anuncio}</span>
              <span className="text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>{a.red}</span>
              <span className="text-[13px] font-bold" style={mono}>{a.chats}</span>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-2xl p-5 flex flex-col gap-3" style={tarjeta}>
        <div className="flex items-center gap-2">
          <Megaphone size={16} style={{ color: 'var(--accent)' }} />
          <span className="text-[15px] font-bold tracking-tight" style={{ color: TEXTO_PRIMARIO }}>Frases de tus anuncios y QR</span>
        </div>
        <p className="text-[12.5px] leading-relaxed" style={{ color: TEXTO_SECUNDARIO }}>
          Los anuncios de Facebook e Instagram que abren WhatsApp casi siempre se reconocen solos. Para no perder ninguno (y para TikTok, que no lo avisa), pon aquí el mensaje que tu anuncio deja escrito al cliente. Usa una frase que la gente no escriba por su cuenta, por ejemplo <b>"Hola, vi su anuncio y quiero información"</b>: con "Hola, quiero información" también contarían clientes que no vienen del anuncio. Una frase solo cuenta si es el primer mensaje del chat. Para un <b>QR impreso</b> (banner, volante, desfile) que abre WhatsApp con un mensaje ya escrito, pon ese mensaje y elige <b>QR / banner</b>.
        </p>
        {!!datos?.comunes?.length && (
          <p className="text-[12px] leading-relaxed" style={{ color: TEXTO_TERCIARIO }}>
            Además, siempre se reconocen los textos que WhatsApp deja escritos en un anuncio: {datos.comunes.map((x) => `"${x}"`).join(', ')}.
          </p>
        )}
        {frases.map((f, i) => (
          <div key={i} className="flex flex-wrap sm:flex-nowrap gap-2 items-center">
            <input value={f.texto} onChange={(e) => setFrases(frases.map((x, j) => (j === i ? { ...x, texto: e.target.value } : x)))} placeholder="Ej. Hola, vi su anuncio y quiero información" className={`${claseCampo} font-normal flex-1 min-w-0`} style={estiloCampo} />
            <select value={f.red} onChange={(e) => setFrases(frases.map((x, j) => (j === i ? { ...x, red: e.target.value as Frase['red'] } : x)))} className={`${claseCampo} font-normal`} style={estiloCampo}>
              {REDES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button type="button" aria-label="Quitar" onClick={() => setFrases(frases.filter((_, j) => j !== i))} className="p-1.5 rounded-md shrink-0" style={{ color: TEXTO_TERCIARIO }}>
              <Trash2 size={15} />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Boton tamano="sm" icono={Plus} onClick={() => setFrases([...frases, { texto: '', red: 'Facebook Ads' }])}>Agregar frase</Boton>
          <Boton tamano="sm" variante="primario" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando y revisando chats…' : 'Guardar'}</Boton>
        </div>
      </div>
    </div>
  );
}
