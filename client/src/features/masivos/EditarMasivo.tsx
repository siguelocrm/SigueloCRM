import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { BORDE, TEXTO_PRIMARIO, TEXTO_SECUNDARIO, TEXTO_TERCIARIO } from '../../lib/tema';
import { Boton, useToast } from '../../components/ui';
import { claseCampo, estiloArea, estiloCampo } from '../seguimiento/estilos';

// Cambiar un envío masivo en marcha (SígueloCRM). El servidor relee el envío antes de cada mensaje:
// los cambios valen desde el próximo; lo que ya salió no se toca. A quiénes, el número y la imagen no
// se cambian aquí (cambiarían el avance): para eso, se cancela y se crea otro.

export type MasivoEditable = {
  id: string;
  nombre: string;
  textos: string[];
  media_tipo: 'imagen' | 'pdf' | null;
  estado: 'programado' | 'enviando' | 'pausado' | 'terminado' | 'cancelado';
  hora_inicio: string;
  hora_fin: string;
  pausa_min_seg?: number;
  pausa_max_seg?: number;
  maximo_diario: number;
  adaptar?: boolean;
};

export default function EditarMasivo({ m, onCerrar, onGuardado }: { m: MasivoEditable; onCerrar: () => void; onGuardado: () => void }) {
  const toast = useToast();
  const [nombre, setNombre] = useState(m.nombre);
  const [textos, setTextos] = useState<string[]>(m.textos.length ? m.textos : ['']);
  const [desde, setDesde] = useState(m.hora_inicio);
  const [hasta, setHasta] = useState(m.hora_fin);
  const [pausaMin, setPausaMin] = useState(m.pausa_min_seg ?? 40);
  const [pausaMax, setPausaMax] = useState(m.pausa_max_seg ?? 120);
  const [maximo, setMaximo] = useState(m.maximo_diario);
  const [adaptar, setAdaptar] = useState(!!m.adaptar);
  const [guardando, setGuardando] = useState(false);

  const guardar = async () => {
    const limpios = textos.map((t) => t.trim()).filter(Boolean);
    if (!nombre.trim()) return toast('Ponle un nombre al envío.', 'error');
    if (!limpios.length && !m.media_tipo) return toast('Escribe el mensaje.', 'error');
    if (desde >= hasta) return toast('La hora de inicio tiene que ser antes que la de fin.', 'error');
    setGuardando(true);
    const r = await llamarBackend(`/siguelo/masivos/${m.id}/accion`, {
      accion: 'editar',
      cambios: { nombre: nombre.trim(), textos: limpios, hora_inicio: desde, hora_fin: hasta, pausa_min_seg: pausaMin, pausa_max_seg: Math.max(pausaMin, pausaMax), maximo_diario: maximo, adaptar },
    }).catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    setGuardando(false);
    if (!r.ok) return toast(r.error || 'No se pudo guardar.', 'error');
    toast('Listo: los cambios valen desde el próximo mensaje.', 'ok');
    onGuardado();
  };

  const campo = (etiqueta: string, hijo: React.ReactNode, ayuda?: string) => (
    <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>
      {etiqueta}
      {hijo}
      {ayuda && <span className="font-normal text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>{ayuda}</span>}
    </label>
  );

  return (
    <div className="flex flex-col gap-3 rounded-lg p-3" style={{ border: `1px solid ${BORDE}`, backgroundColor: 'var(--surface-2)' }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13.5px] font-bold" style={{ color: TEXTO_PRIMARIO }}>Cambiar este envío</span>
        <Boton tamano="sm" variante="fantasma" icono={X} onClick={onCerrar} aria-label="Cerrar" />
      </div>
      <span className="text-[12px]" style={{ color: TEXTO_SECUNDARIO }}>
        Los cambios valen <b>desde el próximo mensaje</b>: lo que ya salió no cambia y el envío sigue donde va. A quiénes, el número y la imagen no se
        cambian aquí (para eso, cancélalo y crea otro).
      </span>
      {campo('Nombre del envío', <input value={nombre} onChange={(e) => setNombre(e.target.value)} className={claseCampo} style={estiloCampo} />)}
      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>Mensaje {textos.length > 1 && <span className="font-normal" style={{ color: TEXTO_TERCIARIO }}>(a cada persona le llega una versión al azar)</span>}</span>
        {textos.map((t, i) => (
          <div key={i} className="flex gap-1.5 items-start">
            <textarea value={t} onChange={(e) => setTextos((p) => p.map((x, j) => (j === i ? e.target.value : x)))} rows={3} className={`${claseCampo} font-normal resize-y flex-1`} style={estiloArea} />
            {textos.length > 1 && <Boton tamano="sm" variante="fantasma" icono={X} onClick={() => setTextos((p) => p.filter((_, j) => j !== i))} aria-label="Quitar esta versión" />}
          </div>
        ))}
        <Boton tamano="sm" icono={Plus} className="self-start" onClick={() => setTextos((p) => [...p, ''])}>Otra versión</Boton>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {campo('Envía desde las', <input type="time" value={desde} onChange={(e) => setDesde(e.target.value)} className={claseCampo} style={estiloCampo} />)}
        {campo('Hasta las', <input type="time" value={hasta} onChange={(e) => setHasta(e.target.value)} className={claseCampo} style={estiloCampo} />)}
        {campo('Pausa mínima (s)', <input type="number" min={20} max={3600} value={pausaMin} onChange={(e) => setPausaMin(Number(e.target.value))} className={claseCampo} style={estiloCampo} />)}
        {campo('Pausa máxima (s)', <input type="number" min={20} max={3600} value={pausaMax} onChange={(e) => setPausaMax(Number(e.target.value))} className={claseCampo} style={estiloCampo} />)}
        {campo('Máximo por día', <input type="number" min={1} max={1000} value={maximo} onChange={(e) => setMaximo(Number(e.target.value))} className={claseCampo} style={estiloCampo} />, 'Suma los masivos de este número (las publicaciones en grupos se cuentan aparte).')}
      </div>
      <label className="flex items-start gap-2 text-[12.5px] cursor-pointer" style={{ color: TEXTO_SECUNDARIO }}>
        <input type="checkbox" className="mt-0.5" checked={adaptar} onChange={(e) => setAdaptar(e.target.checked)} />
        <span><b style={{ color: TEXTO_PRIMARIO }}>Que la IA adapte el mensaje a cada cliente si corresponde.</b> Desde el próximo mensaje.</span>
      </label>
      <div className="flex gap-2 justify-end">
        <Boton tamano="sm" onClick={onCerrar}>Cancelar</Boton>
        <Boton tamano="sm" variante="primario" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar cambios'}</Boton>
      </div>
    </div>
  );
}
