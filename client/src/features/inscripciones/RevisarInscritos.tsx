import { useMemo, useState } from 'react';
import { Download, MessageCircle, Search } from 'lucide-react';
import { llamarBackend } from '../../lib/backend';
import { BORDE, TEXTO_PRIMARIO, TEXTO_SECUNDARIO, TEXTO_TERCIARIO } from '../../lib/tema';
import { Boton, Tarjeta, useToast } from '../../components/ui';
import { claseCampo, estiloCampo } from '../seguimiento/estilos';
import type { Curso } from './tipos';

// "Revisar inscritos": de un curso, todos los que pagaron y los que en el chat dijeron que pagaron (o mandaron
// un comprobante). La IA lee cada chat: si falta alguno, y el nivel y el horario de cada uno (para agregarlos a su grupo).

type Pago = { id: string; estado: string; monto: number | null; alumno: string | null; plan: string | null; grupo: string | null; horario: string | null };
type Candidato = {
  clave: string;
  conversacion_id: string | null;
  telefono: string;
  nombre: string | null;
  linea: string | null;
  pago: Pago | null;
  en_aula: { nombre: string; usuario: string; vigente: boolean; hasta: string | null }[] | null;
};
type Lectura = { dijo: boolean; alumno: string; nivel: string; horario: string; nota: string };
type Fila = Candidato & { lectura?: Lectura };
type Tono = 'ok' | 'warn' | 'bad';
type Filtro = 'todos' | 'revisar' | 'inscritos';

const TANDA = 12;
const hace30 = () => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

function estadoDe(f: Fila): { texto: string; tono: Tono } | null {
  const e = f.pago?.estado;
  if (e === 'inscrito' || e === 'reservado') return { texto: 'Inscrito', tono: 'ok' };
  if (e === 'datos') return { texto: 'Pagó · faltan sus datos', tono: 'warn' };
  if (e === 'revisar' || e === 'leyendo') return { texto: 'Pago por revisar', tono: 'warn' };
  if (f.lectura?.dijo) return { texto: e === 'rechazado' ? 'Dijo que pagó · su pago fue rechazado' : 'Dijo que pagó · no hay pago', tono: 'bad' };
  return null; // solo preguntó, o un pago rechazado sin más
}
const alumnoDe = (f: Fila) => f.lectura?.alumno || f.pago?.alumno || f.nombre || `+${f.telefono.split('@')[0]}`;
const nivelDe = (f: Fila) => f.lectura?.nivel || f.pago?.plan || '';
const horarioDe = (f: Fila) => f.pago?.horario || f.lectura?.horario || '';
const COLOR: Record<Tono, string> = { ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)' };

export default function RevisarInscritos({ cursos, onAbrirChat }: { cursos: Curso[]; onAbrirChat?: (telefono: string) => void }) {
  const toast = useToast();
  const [cursoId, setCursoId] = useState(() => (cursos.find((k) => k.aula && k.activo) ?? cursos.find((k) => k.activo) ?? cursos[0])?.id ?? '');
  const [desde, setDesde] = useState(hace30);
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [avance, setAvance] = useState<{ hechos: number; total: number } | null>(null);
  const [filtro, setFiltro] = useState<Filtro>('todos');

  const revisar = async () => {
    if (!cursoId || avance) return;
    setFilas(null);
    setAvance({ hechos: 0, total: 0 });
    const cuerpo = { curso_id: cursoId, desde: new Date(`${desde}T00:00:00`).toISOString() };
    const r = await llamarBackend('/siguelo/inscritos/candidatos', cuerpo).catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
    if (!r.ok) {
      setAvance(null);
      return toast(r.error || 'No se pudo revisar.', 'error');
    }
    const lista: Fila[] = r.data.candidatos;
    const conChat = lista.filter((f) => f.conversacion_id).map((f) => f.conversacion_id!);
    setAvance({ hechos: 0, total: conChat.length });
    const lecturas: Record<string, Lectura> = {};
    for (let i = 0; i < conChat.length; i += TANDA) {
      const l = await llamarBackend('/siguelo/inscritos/leer', { ...cuerpo, conversaciones: conChat.slice(i, i + TANDA) }).catch(() => ({ ok: false, data: null, error: 'No se pudo conectar con el servidor.' }));
      if (!l.ok) {
        toast(`${l.error || 'No se pudieron leer los chats.'} Te muestro lo que alcanzó a leer.`, 'error');
        break;
      }
      Object.assign(lecturas, l.data.lecturas);
      setAvance({ hechos: Math.min(conChat.length, i + TANDA), total: conChat.length });
    }
    setFilas(lista.map((f) => ({ ...f, lectura: f.conversacion_id ? lecturas[f.conversacion_id] : undefined })));
    setAvance(null);
  };

  const visibles = useMemo(() => (filas || []).filter((f) => estadoDe(f)), [filas]);
  const faltan = visibles.filter((f) => estadoDe(f)!.tono !== 'ok');
  const inscritos = visibles.filter((f) => estadoDe(f)!.tono === 'ok');
  const mostradas = (filtro === 'revisar' ? faltan : filtro === 'inscritos' ? inscritos : visibles)
    .slice()
    .sort((a, b) => Number(estadoDe(a)!.tono === 'ok') - Number(estadoDe(b)!.tono === 'ok') || nivelDe(a).localeCompare(nivelDe(b)) || horarioDe(a).localeCompare(horarioDe(b)) || alumnoDe(a).localeCompare(alumnoDe(b)));
  // Para armar los grupos: cuántos hay de cada nivel y horario.
  const grupos = useMemo(() => {
    const m = new Map<string, { nivel: string; horario: string; nombres: string[] }>();
    for (const f of visibles) {
      const k = `${nivelDe(f) || 'Sin nivel'}|${horarioDe(f) || 'Sin horario'}`;
      const g = m.get(k) ?? { nivel: nivelDe(f) || 'Sin nivel', horario: horarioDe(f) || 'Sin horario', nombres: [] };
      g.nombres.push(alumnoDe(f));
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.nombres.length - a.nombres.length);
  }, [visibles]);

  const bajarCSV = () => {
    const celda = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lineas = [
      ['Alumno', 'Nombre en WhatsApp', 'Teléfono', 'Número', 'Estado', 'Nivel', 'Horario', 'Plan del aula', 'Grupo del aula', 'Cuenta en el aula', 'Nota'].map(celda).join(';'),
      ...mostradas.map((f) =>
        [alumnoDe(f), f.nombre ?? '', `+${f.telefono.split('@')[0]}`, f.linea ?? '', estadoDe(f)!.texto, nivelDe(f), horarioDe(f), f.pago?.plan ?? '', f.pago?.grupo ?? '', (f.en_aula || []).map((a) => a.usuario).join(', '), f.lectura?.nota ?? '']
          .map(celda)
          .join(';'),
      ),
    ];
    const url = URL.createObjectURL(new Blob(['﻿' + lineas.join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `revisar-inscritos-${desde}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const curso = cursos.find((k) => k.id === cursoId);
  return (
    <div className="flex flex-col gap-3">
      <Tarjeta className="p-4 flex flex-col gap-3">
        <span className="text-[13px]" style={{ color: TEXTO_SECUNDARIO }}>
          La IA revisa los chats de los que pagaron y de los que dijeron que pagaron o mandaron un comprobante. Te dice <b>si falta alguno</b> y el <b>nivel y horario</b> de cada uno, para que los agregues a su grupo.
        </span>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>
            Curso
            <select value={cursoId} onChange={(e) => setCursoId(e.target.value)} className={`${claseCampo} font-normal`} style={estiloCampo}>
              {cursos.map((k) => <option key={k.id} value={k.id}>{k.nombre}{k.activo ? '' : ' (apagado)'}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>
            Desde
            <input type="date" value={desde} onChange={(e) => e.target.value && setDesde(e.target.value)} className={`${claseCampo} font-normal`} style={estiloCampo} />
          </label>
          <Boton variante="primario" icono={Search} onClick={revisar} disabled={!cursoId || !!avance}>{avance ? 'Revisando…' : 'Revisar con la IA'}</Boton>
        </div>
        {avance && (
          <span className="text-[12.5px]" style={{ color: TEXTO_TERCIARIO }}>
            {avance.total ? `La IA está leyendo los chats: ${avance.hechos} de ${avance.total}…` : 'Buscando los pagos y los chats…'}
          </span>
        )}
      </Tarjeta>

      {filas && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Tarjeta className="p-4 flex flex-col gap-1">
              <span className="text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>Inscritos</span>
              <span className="text-[22px] font-bold num" style={{ color: TEXTO_PRIMARIO }}>{inscritos.length}</span>
              <span className="text-[12px]" style={{ color: TEXTO_TERCIARIO }}>con el pago aprobado en {curso?.nombre}</span>
            </Tarjeta>
            <Tarjeta className="p-4 flex flex-col gap-1">
              <span className="text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>Para revisar</span>
              <span className="text-[22px] font-bold num" style={{ color: faltan.length ? 'var(--bad)' : TEXTO_PRIMARIO }}>{faltan.length}</span>
              <span className="text-[12px]" style={{ color: TEXTO_TERCIARIO }}>dijeron que pagaron y no hay pago aprobado, o falta algo</span>
            </Tarjeta>
            <Tarjeta className="p-4 flex flex-col gap-1">
              <span className="text-[12.5px] font-semibold" style={{ color: TEXTO_SECUNDARIO }}>Chats revisados</span>
              <span className="text-[22px] font-bold num" style={{ color: TEXTO_PRIMARIO }}>{filas.length}</span>
              <span className="text-[12px]" style={{ color: TEXTO_TERCIARIO }}>{filas.length - visibles.length} solo preguntaron (no se muestran)</span>
            </Tarjeta>
          </div>

          {grupos.length > 0 && (
            <Tarjeta className="p-4 flex flex-col gap-2">
              <span className="text-[13px] font-bold" style={{ color: TEXTO_PRIMARIO }}>Por nivel y horario</span>
              {grupos.map((g) => (
                <div key={`${g.nivel}|${g.horario}`} className="text-[12.5px]" style={{ color: TEXTO_SECUNDARIO }}>
                  <b style={{ color: TEXTO_PRIMARIO }}>{g.nivel}</b> · {g.horario} — <b>{g.nombres.length}</b>: <span style={{ color: TEXTO_TERCIARIO }}>{g.nombres.join(', ')}</span>
                </div>
              ))}
            </Tarjeta>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {([['todos', `Todos (${visibles.length})`], ['revisar', `Para revisar (${faltan.length})`], ['inscritos', `Inscritos (${inscritos.length})`]] as [Filtro, string][]).map(([v, t]) => (
              <button
                key={v}
                type="button"
                aria-pressed={filtro === v}
                onClick={() => setFiltro(v)}
                className="rounded-full px-2.5 py-1 text-[12px] font-semibold"
                style={{ border: `1px solid ${filtro === v ? 'var(--accent)' : BORDE}`, backgroundColor: filtro === v ? 'var(--accent-soft)' : 'var(--surface)', color: filtro === v ? 'var(--accent)' : TEXTO_SECUNDARIO }}
              >
                {t}
              </button>
            ))}
            <Boton tamano="sm" icono={Download} onClick={bajarCSV} disabled={!mostradas.length}>Bajar en Excel (CSV)</Boton>
          </div>

          {mostradas.length === 0 ? (
            <span className="text-[13px]" style={{ color: TEXTO_TERCIARIO }}>{filtro === 'revisar' ? 'No falta nadie: todos los que dijeron que pagaron tienen su pago aprobado.' : 'No hay nadie en esta lista.'}</span>
          ) : (
            <Tarjeta className="overflow-x-auto">
              <table className="w-full text-[12.5px]" style={{ color: TEXTO_SECUNDARIO }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${BORDE}` }}>
                    {['Alumno', 'Estado', 'Nivel', 'Horario', 'Aula', ''].map((t) => <th key={t} className="text-left font-semibold px-3 py-2 whitespace-nowrap">{t}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {mostradas.map((f) => {
                    const e = estadoDe(f)!;
                    return (
                      <tr key={f.clave} style={{ borderBottom: `1px solid ${BORDE}` }}>
                        <td className="px-3 py-2">
                          <div style={{ color: TEXTO_PRIMARIO }} className="font-semibold">{alumnoDe(f)}</div>
                          <div className="text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>
                            {[f.nombre && f.nombre !== alumnoDe(f) ? f.nombre : null, `+${f.telefono.split('@')[0]}`, f.linea].filter(Boolean).join(' · ')}
                          </div>
                          {f.lectura?.nota && <div className="text-[11.5px]" style={{ color: TEXTO_SECUNDARIO }}>📝 {f.lectura.nota}</div>}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-semibold" style={{ color: COLOR[e.tono] }}>{e.texto}</td>
                        <td className="px-3 py-2">{nivelDe(f) || '—'}{f.pago?.plan && f.lectura?.nivel && f.lectura.nivel !== f.pago.plan ? <div className="text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>Plan: {f.pago.plan}</div> : null}</td>
                        <td className="px-3 py-2">{horarioDe(f) || '—'}{f.pago?.grupo ? <div className="text-[11.5px]" style={{ color: TEXTO_TERCIARIO }}>Grupo: {f.pago.grupo}</div> : null}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{f.en_aula === null ? '—' : f.en_aula.length ? f.en_aula.map((a) => `${a.usuario}${a.vigente ? '' : ' (sin plan vigente)'}`).join(', ') : <span style={{ color: 'var(--bad)' }}>Sin cuenta</span>}</td>
                        <td className="px-3 py-2">
                          {onAbrirChat && (
                            <button type="button" title="Abrir el chat" aria-label="Abrir el chat" onClick={() => onAbrirChat(f.telefono)} style={{ color: 'var(--accent)' }}>
                              <MessageCircle size={16} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Tarjeta>
          )}
        </>
      )}
    </div>
  );
}
