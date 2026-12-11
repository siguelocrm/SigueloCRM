// Prueba del grupo de padres (server/src/siguelo/club/grupoPadres.ts): una vez al día, desde las 18:30,
// las familias nuevas del sistema del club pasan a «Venta ganada», el CRM las añade al grupo (o les
// manda el link si WhatsApp no deja) y te manda un resumen. Con un club y un WhatsApp falsos.
import assert from 'node:assert/strict';
import { pg, reloj, prepararBase } from './mock-db.mjs';
import { enviados, agregados, linea } from './mock-sesiones.mjs';
import { redirigidos } from './hooks.mjs';

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/siguelo/', import.meta.url).href;
const { conectarClub, olvidarClub } = await import(R + 'club/club.ts');
const { revisarGruposEmpresa, ritmoGrupoPadres } = await import(R + 'club/grupoPadres.ts');
const { olvidarNegocios } = await import(R + 'negocios.ts');
assert.ok(redirigidos.includes('db') && redirigidos.includes('sesiones'));
ritmoGrupoPadres.pausaMinMs = 0;
ritmoGrupoPadres.pausaMaxMs = 0;

// ---------- Sistema del club falso ----------
const CLUB = 'https://club.supabase.co';
const club = { permisoCrm: true, familias: [] as any[], pedidos: [] as (string | null)[] };
const resp = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
const familia = (celular: string, tutor: string, sucursal_id = 'suc-q', hijos = ['Niño Ficticio']) => ({
  celular,
  tutor,
  sucursal_id,
  sucursal: sucursal_id === 'suc-q' ? 'Quillacollo' : sucursal_id === 'suc-qv' ? 'Quillacollo Vacaciones' : 'Cercado',
  hijos,
  inscrito_en: new Date(reloj.ahora).toISOString(),
});
globalThis.fetch = (async (url: string, init: any = {}) => {
  const ruta = String(url).slice(CLUB.length);
  const cuerpo = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : {};
  if (ruta === '/rest/v1/rpc/publico_sucursales') return resp([{ id: 'suc-q', nombre: 'Quillacollo' }, { id: 'suc-qv', nombre: 'Quillacollo Vacaciones' }, { id: 'suc-c', nombre: 'Cercado' }]);
  if (ruta.startsWith('/auth/v1/token')) return resp({ access_token: 'tok', expires_in: 3600 });
  if (ruta === '/rest/v1/rpc/vendedor_yo') return resp({ id: 'vend-1', nombre_completo: 'WhatsApp SígueloCRM' });
  if (ruta === '/rest/v1/rpc/crm_familias_nuevas') {
    club.pedidos.push(cuerpo.p_desde ?? null);
    if (!club.permisoCrm) return resp({ code: '42501', message: 'Este usuario no tiene el permiso de consultas del CRM.' }, 403);
    return resp({ corte: new Date(reloj.ahora).toISOString(), familias: club.familias });
  }
  return resp({ message: `ruta desconocida ${ruta}` }, 404);
}) as typeof fetch;

let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };
const MIN = 60_000;
const DIA = 24 * 60 * MIN;
// 19:00 de La Paz (UTC-4) de un día cualquiera.
reloj.ahora = Date.UTC(2026, 11, 10, 23, 0);

await prepararBase();
const uno = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows[0];
const filas = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows;
const empresa = (await uno(`insert into empresas (nombre) values ('Club Ficticio') returning id`)).id;
const L1 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Quillacollo', '59160000000', 'activo') returning id`, [empresa])).id;
const CODIGO = 'PadresQuillaFicticio1';
const LINK = `https://chat.whatsapp.com/${CODIGO}?s=cl`;
const GRUPO = '120363000000000099@g.us';
const negocio = (await uno(
  `insert into siguelo_negocios (empresa_id, nombre, info_ia, club_sucursal_id, grupos) values ($1, 'Club Quillacollo', 'x', 'suc-q', $2::jsonb) returning id`,
  [empresa, JSON.stringify([{ id: 'g1', nombre: 'Padres', link: LINK, cuando: '', padres: true, sucursales_club: ['suc-q', 'suc-qv'] }])],
)).id;
await pg.query(`insert into siguelo_lineas (linea_id, empresa_id, negocio_id) values ($1, $2, $3)`, [L1, empresa, negocio]);
await pg.query(`insert into siguelo_ia (empresa_id, avisos) values ($1, $2::jsonb)`, [empresa, JSON.stringify({ activo: true, telefono: '79999999', linea_id: null, tipos: {}, max_dia: 30, juntar_min: 0 })]);
const r = await conectarClub(empresa, { url: CLUB, clave_publica: 'anon', usuario: 'WhatsApp', contrasena: 'x' });
assert.ok(r.ok);

// WhatsApp: el número del negocio es administrador del grupo; la mamá A ya está adentro.
linea.user = { id: '59160000000:3@s.whatsapp.net' };
linea.invitaciones = { [CODIGO]: { id: GRUPO, nombre: 'Padres Quillacollo' } };
linea.grupos = { [GRUPO]: [{ id: '59160000000@s.whatsapp.net', admin: 'admin' }, { id: '191919@lid', phoneNumber: '59170000001@s.whatsapp.net' }] };
linea.respuestaAgregar = { '59170000003': '403', '59170000006': '403' };
linea.sinWhatsapp = ['59170000004'];

// B ya escribió al CRM (está en «Primer contacto»). F ya recibió el link en un masivo hace 2 días.
const contactoB = (await uno(`insert into contactos (empresa_id, telefono, nombre) values ($1, '59170000002', 'Beto') returning id, etapa_id`, [empresa]));
const ganada = (await uno(`select id from etapas_venta where empresa_id = $1 and tipo = 'ganada'`, [empresa])).id;
assert.notEqual(contactoB.etapa_id, ganada);
const convF = (await uno(`insert into conversaciones (linea_id, contacto_telefono, estado) values ($1, '59170000006', 'abierto') returning id`, [L1])).id;
await pg.query(`insert into mensajes (conversacion_id, remitente, contenido, creado_en) values ($1, 'agente', $2, $3)`, [convF, `Únase aquí ${LINK}`, new Date(reloj.ahora - 2 * DIA).toISOString()]);

club.familias = [
  familia('70000001', 'Ana Ficticia'),
  familia('70000002', 'Beto Ficticio', 'suc-qv'),
  familia('70000003', 'CARLA FICTICIA', 'suc-q', ['Hijo Uno', 'Hija Dos']),
  familia('70000004', 'Dani Ficticio'),
  familia('70000005', 'Eva De Otra Sucursal', 'suc-c'),
  familia('70000006', 'Fanny Ficticia'),
];
const resumenAviso = async () => (await filas(`select contenido, telefono from siguelo_ia_salida where empresa_id = $1 and referencia = 'grupo_padres' order by creado_en`, [empresa]));

// ---------- 1. Antes de las 18:30 no hace nada ----------
{
  const antes = reloj.ahora;
  reloj.ahora = Date.UTC(2026, 11, 10, 14, 0); // 10:00 en La Paz
  olvidarNegocios();
  assert.equal(await revisarGruposEmpresa(empresa), null);
  assert.equal(club.pedidos.length, 0, 'ni le pregunta al club');
  reloj.ahora = antes;
  paso('antes de las 18:30 no revisa nada');
}

// ---------- 2. La primera revisión ----------
{
  olvidarNegocios();
  olvidarClub();
  const [res] = (await revisarGruposEmpresa(empresa))!;
  assert.deepEqual(club.pedidos, [null], 'la primera vez pide todas las familias vigentes');
  assert.equal(res.familias, 5, 'la de Cercado no es de este grupo');
  assert.deepEqual(res.yaEstaban.map((x: any) => x.telefono), ['59170000001']);
  assert.deepEqual(res.agregados.map((x: any) => x.telefono), ['59170000002']);
  assert.deepEqual(res.links.map((x: any) => x.telefono), ['59170000003']);
  assert.deepEqual(res.linkAntes.map((x: any) => x.telefono), ['59170000006']);
  assert.deepEqual(res.sinWhatsapp.map((x: any) => x.telefono), ['59170000004']);
  assert.equal(res.problema, null);
  assert.deepEqual(agregados.map((a: any) => a.personas[0]), ['59170000002@s.whatsapp.net', '59170000003@s.whatsapp.net', '59170000006@s.whatsapp.net'], 'intenta añadir directo (no a quien ya está ni a quien no tiene WhatsApp)');
  paso('añade directo a los que puede; los demás quedan para el link');

  const aC = enviados.filter((e: any) => e.jid.startsWith('59170000003'));
  assert.equal(aC.length, 1);
  assert.match(aC[0].texto, /^Hola Carla 👋 Le saluda Club Quillacollo\. .*«Padres Quillacollo».*https:\/\/chat\.whatsapp\.com\/PadresQuillaFicticio1/);
  assert.equal(enviados.filter((e: any) => e.jid.startsWith('59170000006')).length, 0, 'a quien ya le llegó el link esta semana no se lo repite');
  assert.equal(enviados.filter((e: any) => !e.jid.startsWith('59170000003')).length, 0, 'nadie más recibe mensajes');
  const chatC = await uno(`select m.contenido from mensajes m join conversaciones c on c.id = m.conversacion_id where c.contacto_telefono = '59170000003'`);
  assert.match(chatC.contenido, /PadresQuillaFicticio1/, 'el link queda en el chat del CRM');
  paso('si WhatsApp no deja añadirla, le manda el link (una sola vez) y queda en su chat');

  assert.equal((await uno(`select etapa_id from contactos where id = $1`, [contactoB.id])).etapa_id, ganada, 'B pasa a Venta ganada');
  assert.equal((await uno(`select etapa_id from contactos where telefono = '59170000003' and empresa_id = $1`, [empresa])).etapa_id, ganada, 'C (nuevo en el CRM) también');
  assert.equal(res.ganadas, 2);
  paso('las familias con chat pasan a «Venta ganada»');

  const guardadas = await filas(`select telefono, resultado, entro_en from siguelo_grupo_padres where empresa_id = $1 order by telefono`, [empresa]);
  assert.deepEqual(guardadas.map((g: any) => `${g.telefono}:${g.resultado}:${g.entro_en ? 'dentro' : '-'}`), [
    '59170000001:ya_estaba:dentro',
    '59170000002:agregado:dentro',
    '59170000003:link:-',
    '59170000004:sin_whatsapp:-',
    '59170000006:link:-',
  ]);
  const [aviso] = await resumenAviso();
  assert.equal(aviso.telefono, '59179999999', 'el resumen va a tu WhatsApp de avisos');
  assert.match(aviso.contenido, /Grupo de padres «Padres Quillacollo»/);
  assert.match(aviso.contenido, /Familias nuevas en el sistema del club: 5/);
  assert.match(aviso.contenido, /Las añadí al grupo: 1 \(Beto Ficticio \(70000002\)\)/);
  assert.match(aviso.contenido, /Les mandé el link .*: 1 \(CARLA FICTICIA \(70000003\) — su privacidad no deja añadirlo\)/);
  assert.match(aviso.contenido, /Sin WhatsApp .*Dani Ficticio \(70000004\)/);
  assert.match(aviso.contenido, /Pasé a «Venta ganada»: 2/);
  const info = await uno(`select grupos_dia, grupos_corte from siguelo_club_info where empresa_id = $1`, [empresa]);
  assert.ok(info.grupos_corte, 'guarda el corte');
  paso('te manda el resumen y guarda hasta dónde revisó');
}

// ---------- 3. Una sola vez al día ----------
{
  reloj.ahora += 30 * MIN;
  assert.equal(await revisarGruposEmpresa(empresa), null);
  assert.equal(club.pedidos.length, 1);
  paso('el mismo día no vuelve a revisar');
}

// ---------- 4. Al día siguiente: Carla entró con el link y hay una familia nueva ----------
{
  reloj.ahora += DIA;
  linea.grupos[GRUPO].push({ id: '292929@lid', phoneNumber: '59170000003@s.whatsapp.net' });
  club.familias = [familia('70000007', 'Gina Ficticia', 'suc-qv'), familia('70000003', 'CARLA FICTICIA')];
  const enviadosAntes = enviados.length;
  const [res] = (await revisarGruposEmpresa(empresa))!;
  assert.ok(club.pedidos[1], 'pide desde el corte anterior');
  assert.ok(new Date(club.pedidos[1]!).getTime() < reloj.ahora - DIA, 'con una hora de margen');
  assert.deepEqual(res.entraron.map((x: any) => x.telefono), ['59170000003'], 've que Carla entró con el link');
  assert.deepEqual(res.agregados.map((x: any) => x.telefono), ['59170000007']);
  assert.equal(enviados.length, enviadosAntes, 'nadie recibe mensajes');
  const [, aviso] = await resumenAviso();
  assert.match(aviso.contenido, /Entraron con el link: 1 \(CARLA FICTICIA/);
  paso('al día siguiente: añade a la familia nueva y te avisa quién entró con el link');
}

// ---------- 5. Si el número no es administrador, solo manda el link y te avisa ----------
{
  reloj.ahora += DIA;
  linea.grupos[GRUPO][0].admin = null;
  club.familias = [familia('70000008', 'Hugo Ficticio')];
  const antes = agregados.length;
  const [res] = (await revisarGruposEmpresa(empresa))!;
  assert.equal(agregados.length, antes, 'no intenta añadir');
  assert.deepEqual(res.links.map((x: any) => x.telefono), ['59170000008']);
  assert.equal(enviados.filter((e: any) => e.jid.startsWith('59170000008')).length, 1);
  assert.match((await resumenAviso()).at(-1).contenido, /no es administrador del grupo/);
  linea.grupos[GRUPO][0].admin = 'admin';
  paso('si el número no es administrador, manda el link y te dice qué hacer');
}

// ---------- 5b. Si el comprobante del club ya lleva el link (aún en la cola), no se lo repite ----------
{
  reloj.ahora += DIA;
  linea.grupos[GRUPO][0].admin = null;
  club.familias = [familia('70000010', 'Juana Ficticia')];
  await pg.query(
    `insert into siguelo_ia_salida (empresa_id, linea_id, telefono, origen, referencia, tipo, contenido, estado, aprobado, vence)
     values ($1, $2, '59170000010', 'pago', 'inscripcion_club', 'texto', $3, 'pendiente', true, now())`,
    [empresa, L1, `Y aquí está el grupo de WhatsApp de nuestra sucursal 👇\n${LINK}`],
  );
  const [res] = (await revisarGruposEmpresa(empresa))!;
  assert.equal(enviados.filter((e: any) => e.jid.startsWith('59170000010')).length, 0, 'no le llega el link dos veces');
  assert.deepEqual(res.links.map((x: any) => x.telefono), []);
  linea.grupos[GRUPO][0].admin = 'admin';
  paso('si el comprobante del club ya le lleva el link, no se lo repite');
}

// ---------- 6. Sin el permiso «Consultas del CRM» te dice cómo darlo ----------
{
  reloj.ahora += DIA;
  club.permisoCrm = false;
  assert.deepEqual(await revisarGruposEmpresa(empresa), []);
  assert.match((await resumenAviso()).at(-1).contenido, /marca «Consultas del CRM» en el vendedor del CRM/);
  club.permisoCrm = true;
  paso('sin el permiso del club, te dice cómo darlo');
}

// ---------- 7. Con el número desconectado no pierde a nadie: reintenta ----------
{
  reloj.ahora += DIA;
  club.familias = [familia('70000009', 'Iris Ficticia')];
  linea.activa = false;
  olvidarNegocios();
  assert.equal(await revisarGruposEmpresa(empresa), null);
  const corte = (await uno(`select grupos_corte from siguelo_club_info where empresa_id = $1`, [empresa])).grupos_corte;
  linea.activa = true;
  reloj.ahora += 5 * MIN;
  const [res] = (await revisarGruposEmpresa(empresa))!;
  assert.deepEqual(res.agregados.map((x: any) => x.telefono), ['59170000009']);
  assert.notEqual(String((await uno(`select grupos_corte from siguelo_club_info where empresa_id = $1`, [empresa])).grupos_corte), String(corte));
  paso('con el número desconectado espera y reintenta (nadie se pierde)');
}

console.log(`\n${ok} pruebas del grupo de padres OK`);
process.exit(0);
