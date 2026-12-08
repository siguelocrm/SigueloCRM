import { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Plus, X } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { supabase } from '../../lib/supabaseClient';
import { useAuth } from '../../lib/AuthContext';
import { BORDE, TEXTO_PRIMARIO, TEXTO_SECUNDARIO, TEXTO_TERCIARIO } from '../../lib/tema';
import { Boton, useToast } from '../../components/ui';
import { claseCampo, estiloArea, estiloCampo } from '../seguimiento/estilos';

// Cambiar un envío masivo en marcha (SígueloCRM). El servidor relee el envío antes de cada mensaje:
// los cambios valen desde el próximo; lo que ya salió no se toca. A quiénes y el número no se cambian
// aquí (cambiarían el avance): para eso, se cancela y se crea otro. El mensaje, la imagen o el PDF, sí.

export type MasivoEditable = {
  id: string;
  nombre: string;
  textos: string[];
  empresa_id?: string;
  media_tipo: 'imagen' | 'pdf' | null;
  media_url?: string | null;
  media_nombre?: string | null;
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
  const { usuario } = useAuth();
  const [nombre, setNombre] = useState(m.nombre);
  const [textos, setTextos] = useState<string[]>(m.textos.length ? m.textos : ['']);
  const [desde, setDesde] = useState(m.hora_inicio);
  const [hasta, setHasta] = useState(m.hora_fin);
  const [pausaMin, setPausaMin] = useState(m.pausa_min_seg ?? 40);
  const [pausaMax, setPausaMax] = useState(m.pausa_max_seg ?? 120);
  const [maximo, setMaximo] = useState(m.maximo_diario);
  const [adaptar, setAdaptar] = useState(!!m.adaptar);
  const [guardando, setGuardando] = useState(false);
  const [media, setMedia] = useState<{ tipo: 'imagen' | 'pdf'; url: string; nombre: string } | null>(
    m.media_tipo && m.media_url ? { tipo: m.media_tipo, url: m.media_url, nombre: m.media_nombre || (m.media_tipo === 'pdf' ? 'documento.pdf' : 'imagen') } : null,
  );
  const [subiendo, setSubiendo] = useState(false);
  const inputImagen = useRef<HTMLInputElement>(null);
  const inputPdf = useRef<HTMLInputElement>(null);

  const subir = async (file: File, tipo: 'imagen' | 'pdf') => {
    if (file.size > 15 * 1024 * 1024) return toast('El archivo pesa más de 15 MB.', 'error');
    setSubiendo(true);
    const ext = file.name.split('.').pop() || (tipo === 'pdf' ? 'pdf' : 'jpg');
    const ruta = `${m.empresa_id || usuario?.empresa_id}/masivos/${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from('media').upload(ruta, file);
    setSubiendo(false);
    if (error) return toast(`No se pudo subir: ${error.message}`, 'error');
    setMedia({ tipo, url: supabase.storage.from('media').getPublicUrl(ruta).data.publicUrl, nombre: file.name });
  };

  const guardar = async () => {
    const limpios = textos.map((t) => t.trim()).filter(Boolean);
    if (!nombre.trim()) return toast('Ponle un nombre al envío.', 'error');
    if (!limpios.length && !media) return toast('Escribe el mensaje.', 'error');
    if (desde >= hasta) return toast('La hora de inicio tiene que ser antes que la de fin.', 'error');
    setGuardando(true);
    const r = await llamarBackend(`/siguelo/masivos/${m.id}/accion`, {
      accion: 'editar',
      cambios: { nombre: nombre.trim(), textos: limpios, hora_inicio: desde, hora_fin: hasta, pausa_min_seg: pausaMin, pausa_max_seg: Math.max(pausaMin, pausaMax), maximo_diario: maximo, adaptar, media_tipo: media?.tipo ?? null, media_url: media?.url ?? null, media_nombre: media?.nombre ?? null },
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
        Los cambios valen <b>desde el próximo mensaje</b>: lo que ya salió no cambia y el envío sigue donde va. A quiénes y el número no se cambian
        aquí (para eso, cancélalo y crea otro).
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
      <input ref={inputImagen} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) subir(f, 'imagen'); e.target.value = ''; }} />
      <input ref={inputPdf} type="file" accept="application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) subir(f, 'pdf'); e.target.value = ''; }} />
      {media ? (
        <div className="flex items-center gap-2 rounded-lg p-2" style={{ border: `1px solid ${BORDE}` }}>
          {media.tipo === 'imagen' ? <img src={media.url} alt="" className="rounded-md object-cover" style={{ width: 56, height: 56 }} /> : <FileText size={22} color="var(--accent)" />}
          <span className="text-[12.5px] flex-1 truncate" style={{ color: TEXTO_PRIMARIO }}>{media.nombre}<span style={{ color: TEXTO_TERCIARIO }}> · el texto va como {media.tipo === 'imagen' ? 'leyenda de la imagen' : 'leyenda del PDF'}</span></span>
          <Boton tamano="sm" disabled={subiendo} onClick={() => (media.tipo === 'imagen' ? inputImagen : inputPdf).current?.click()}>{subiendo ? 'Subiendo…' : 'Cambiar'}</Boton>
          <button type="button" onClick={() => setMedia(null)} aria-label="Quitar archivo"><X size={15} color={TEXTO_TERCIARIO} /></button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Boton tamano="sm" icono={ImageIcon} disabled={subiendo} onClick={() => inputImagen.current?.click()}>{subiendo ? 'Subiendo…' : 'Agregar imagen'}</Boton>
          <Boton tamano="sm" icono={FileText} disabled={subiendo} onClick={() => inputPdf.current?.click()}>Agregar PDF</Boton>
        </div>
      )}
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
