// Prueba de la conexión con tu sistema del club: la IA ve horarios, cupos y
// precios en vivo, y una inscripción pagada queda como "reserva de vendedor".
// Con un sistema del club falso (imita sus funciones), WhatsApp falso y OpenAI falsa.
import assert from 'node:assert/strict';
import { pg, reloj, prepararBase, subidos } from './mock-db.mjs';
import { enviados } from './mock-sesiones.mjs';
import { redirigidos } from './hooks.mjs';

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/siguelo/', import.meta.url).href;
const { conectarClub, olvidarClub } = await import(R + 'club/club.ts');
const { revisarPagos } = await import(R + 'pagos/inscripcion.ts');
const { leerPendientes } = await import(R + 'ia/lector.ts');
const { procesarSalida } = await import(R + 'ia/salida.ts');
const { olvidarCache, empresasConIA } = await import(R + 'ia/config.ts');
const { olvidarNegocios } = await import(R + 'negocios.ts');
assert.ok(redirigidos.includes('db') && redirigidos.includes('sesiones'));

// ---------- Sistema del club falso ----------
const CLUB = 'https://club.supabase.co';
const GRUPOS = [
  { grupo: 'g1', curso: 'Ajedrez', curso_id: 'c-aj', dias: [1, 3, 5], hora_inicio: '16:00', hora_fin: '17:00', cupo: 'libre', quedan: null },
  { grupo: 'g2', curso: 'Ajedrez', curso_id: 'c-aj', dias: [6], hora_inicio: '10:00', hora_fin: '11:00', cupo: 'lleno', quedan: 0 },
  { grupo: 'g3', curso: 'Dibujo y Pintura', curso_id: 'c-dib', dias: [1, 3, 5], hora_inicio: '17:00', hora_fin: '18:00', cupo: 'pocos', quedan: 2 },
];
const TARIFAS = [
  { id: 't1', nombre: 'Lunes, miércoles y viernes', dias: [1, 3, 5], clases: 12, precios: [180, 299, 380], desde: null, hasta: null, promocion: false },
  { id: 't2', nombre: 'Solo sábados', dias: [6], clases: 4, precios: [100, 150, 200], desde: null, hasta: null, promocion: false },
];
const club = { reservas: [] as any[], fotos: [] as string[], estados: new Map<string, string>(), logins: 0, permisoCrm: true, comprobantes: [] as any[], consultas: [] as any[], nuevos: [] as any[], saldos: [] as any[], faltas: [] as any[], profes: [] as any[] };
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const resp = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

// ---------- OpenAI falsa ----------
let comprobante: Record<string, unknown> = {};
let datosClub: (usuario: string, sistema: string) => any = () => ({});
let responder: (sistema: string) => any = () => ({ resumen: 'x' });
const llamadas: { sistema: string; usuario: string }[] = [];

const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: string, init: any = {}) => {
  const u = String(url);
  if (u.startsWith('https://falso/')) return new Response(JPG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  if (u.startsWith(CLUB)) {
    const ruta = u.slice(CLUB.length);
    const auth = init.headers?.Authorization ?? '';
    const cuerpo = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : {};
    if (ruta === '/rest/v1/rpc/publico_sucursales') return resp([{ id: 'suc-quilla', nombre: 'Quillacollo', departamento: 'Cochabamba' }, { id: 'suc-cercado', nombre: 'Cercado', departamento: 'Cochabamba' }]);
    if (ruta === '/rest/v1/rpc/publico_cursos') return resp(cuerpo.p_branch === 'suc-quilla' ? GRUPOS : []);
    if (ruta === '/rest/v1/rpc/publico_tarifas') return resp(TARIFAS);
    if (ruta.startsWith('/auth/v1/token')) {
      club.logins++;
      return cuerpo.email === 'whatsapp@usuarios.infinitychess.local' && cuerpo.password === 'clave-prueba'
        ? resp({ access_token: 'tok-vendedor', expires_in: 3600 })
        : resp({ error_description: 'Invalid login credentials' }, 400);
    }
    if (auth !== 'Bearer tok-vendedor') return resp({ message: 'sin sesión' }, 401);
    if (ruta === '/rest/v1/rpc/vendedor_yo') return resp({ id: 'vend-1', nombre_completo: 'WhatsApp SígueloCRM', sucursales: [{ id: 'suc-quilla', nombre: 'Quillacollo' }] });
    if (ruta.startsWith('/storage/v1/object/reservas/')) {
      club.fotos.push(ruta.replace('/storage/v1/object/reservas/', ''));
      return resp({ Key: ruta });
    }
    if (ruta === '/rest/v1/rpc/vendedor_reservar') {
      club.reservas.push(cuerpo.p_reserva);
      club.estados.set(cuerpo.p_reserva.id, 'pendiente');
      return resp(null);
    }
    if (ruta.startsWith('/rest/v1/rpc/crm_')) {
      club.consultas.push({ fn: ruta.slice(13), ...cuerpo });
      if (!club.permisoCrm) return resp({ code: '42501', message: 'Este usuario no tiene el permiso de consultas del CRM.' }, 403);
      if (ruta === '/rest/v1/rpc/crm_estudiantes_por_celular')
        return resp(cuerpo.p_celular === '70000009'
          ? { tutor: 'Rosa Quispe', hijos: [{ nombre: 'Leo Quispe', numero: 'Q1-0009', estado: 'activo', sucursal: 'Quillacollo', cursos: [{ curso: 'Ajedrez', sucursal: 'Quillacollo', dias: [1, 3, 5], hora_inicio: '16:00', hora_fin: '17:00', estado: 'saldo', fin: '2027-01-13', saldo: 50 }] }] }
          : { tutor: null, hijos: [] });
      if (ruta === '/rest/v1/rpc/crm_saldos_del_dia') return resp({ fecha: cuerpo.p_fecha, familias: club.saldos });
      if (ruta === '/rest/v1/rpc/crm_faltas_seguidas') return resp({ fecha: cuerpo.p_fecha, avisos: club.faltas });
      if (ruta === '/rest/v1/rpc/crm_avisos_profesores') return resp({ fecha: cuerpo.p_fecha, profesores: club.profes });
      if (ruta === '/rest/v1/rpc/crm_comprobantes_nuevos') return resp({ comprobantes: club.nuevos.filter((c) => c.registrado_en >= cuerpo.p_desde) });
      if (ruta === '/rest/v1/rpc/crm_verificar_recibo')
        return resp(cuerpo.p_numero === 'Q1-R000777'
          ? { existe: true, numero: 'Q1-R000777', tipo: 'pago', sucursal: 'Quillacollo', emitido_en: '2026-12-01T15:00:00Z', total_pagado: 180, saldo: 0, tutor_celular: '70000011', estudiantes: ['Leo Quispe'], cursos: ['Ajedrez'], anulado: false }
          : { existe: false, numero: cuerpo.p_numero });
      if (ruta === '/rest/v1/rpc/crm_comprobantes_por_celular')
        return resp({ comprobantes: club.comprobantes.filter((c) => c.contenido.tutor?.celular === cuerpo.p_celular && c.emitido_en >= cuerpo.p_desde), anulados: [] });
    }
    if (ruta === '/rest/v1/rpc/vendedor_reservas') return resp([...club.estados].map(([id, estado]) => ({ id, estado, motivo: estado === 'rechazada' ? 'la familia no vino' : null })));
    return resp({ message: `ruta desconocida ${ruta}` }, 404);
  }
  if (!u.startsWith('https://api.openai.com/')) return fetchReal(url, init);
  const { messages } = JSON.parse(init.body);
  const [sis, usr] = [messages[0], messages[messages.length - 1]];
  let json: unknown;
  if (Array.isArray(usr.content)) json = comprobante;
  else if (String(sis.content).startsWith('Ayudas a inscribir a un cliente que ya pagó en un club')) {
    llamadas.push({ sistema: sis.content, usuario: usr.content });
    json = datosClub(usr.content, sis.content);
  } else {
    llamadas.push({ sistema: sis.content, usuario: usr.content });
    json = responder(sis.content);
  }
  return resp({ choices: [{ message: { content: JSON.stringify(json) } }], usage: { prompt_tokens: 700, completion_tokens: 60 } });
}) as typeof fetch;

const MIN = 60_000;
reloj.ahora = Date.now() - 60 * MIN;
const iso = (t: number) => new Date(t).toISOString();
const avanzar = (x: number) => { reloj.ahora += x; };
const hoyLP = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date(reloj.ahora));
let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };

await prepararBase();
const uno = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows[0];
const empresa = (await uno(`insert into empresas (nombre) values ('Infinity Chess') returning id`)).id;
const L1 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Quillacollo', '591', 'activo') returning id`, [empresa])).id;
const negocio = (await uno(`insert into siguelo_negocios (empresa_id, nombre, info_ia) values ($1, 'Club Quillacollo', 'Club de ajedrez y cursos para niños.') returning id`, [empresa])).id;
await pg.query(`insert into siguelo_lineas (linea_id, empresa_id, negocio_id) values ($1, $2, $3)`, [L1, empresa, negocio]);
await pg.query(
  `insert into siguelo_ia (empresa_id, activa, modo, desde, hasta, espera_min_seg, espera_max_seg, avisos) values ($1, true, 'automatico', '00:00', '23:59', 0, 0, $2::jsonb)`,
  [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: null, tipos: {}, max_dia: 30, juntar_min: 0 })],
);
await pg.query(`insert into siguelo_ia_clave (empresa_id, clave) values ($1, 'sk-prueba')`, [empresa]);
const curso = (await uno(
  `insert into siguelo_cursos (empresa_id, negocio_id, nombre, precio, moneda, destinatario, cuenta, link_grupo, club)
   values ($1, $2, 'Inscripción Club Quillacollo', 0, 'Bs', 'Gustavo Herbas', '', 'https://chat.whatsapp.com/CLUB', true) returning id`,
  [empresa, negocio],
)).id;

const config = async () => {
  olvidarCache();
  olvidarNegocios();
  const [c] = await empresasConIA();
  return c;
};
const salida = async () => {
  for (let i = 0; i < 12; i++) {
    const antes = enviados.length;
    await procesarSalida(await config());
    avanzar(10_000);
    if (enviados.length === antes && i > 1) break;
  }
};
const chat = async (tel: string, nombre: string) => {
  const conv = (await uno(`insert into conversaciones (linea_id, contacto_telefono, contacto_nombre, estado, creado_en) values ($1, $2, $3, 'abierto', $4) returning id`, [L1, tel, nombre, iso(reloj.ahora)])).id;
  const contacto = (await uno(`insert into contactos (empresa_id, telefono, nombre) values ($1, $2, $3) returning id`, [empresa, tel, nombre])).id;
  return { conv, contacto };
};
const escribe = (conv: string, texto: string) => pg.query(`insert into mensajes (conversacion_id, remitente, contenido, creado_en) values ($1, 'cliente', $2, $3)`, [conv, texto, iso(reloj.ahora)]);
const foto = (conv: string, archivo: string) =>
  pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, media_url, creado_en) values ($1, 'cliente', 'imagen', '', $2, $3)`, [conv, `https://falso/storage/v1/object/public/media/${L1}/${archivo}`, iso(reloj.ahora)]);
const pagoDe = async (contacto: string) => uno(`select * from siguelo_pagos where contacto_id = $1 order by creado_en desc limit 1`, [contacto]);
const a = (tel: string) => enviados.filter((e) => e.jid.startsWith(tel));

// ---------- 1. Conectar tu sistema ----------
let r = await conectarClub(empresa, { url: CLUB, clave_publica: 'anon-publica', usuario: 'WhatsApp', contrasena: 'otra' });
assert.equal(r.ok, false);
assert.match((r as any).mensaje, /usuario o la contraseña del vendedor no son correctos/);
r = await conectarClub(empresa, { url: CLUB, clave_publica: 'anon-publica', usuario: 'WhatsApp', contrasena: 'clave-prueba' });
assert.ok(r.ok);
const info = await uno(`select * from siguelo_club_info where empresa_id = $1`, [empresa]);
assert.equal(info.conectado, true);
assert.equal(info.vendedor, 'WhatsApp SígueloCRM');
assert.deepEqual(info.sucursales.map((s: any) => s.nombre), ['Quillacollo', 'Cercado']);
assert.equal((await uno(`select contrasena from siguelo_club where empresa_id = $1`, [empresa])).contrasena, 'clave-prueba', 'la contraseña queda solo del lado del servidor');
paso('se conecta con el usuario del vendedor (y avisa si la contraseña está mal); la página ve las sucursales');

// ---------- 2. La IA responde con horarios, cupos y precios en vivo ----------
await pg.query(`update siguelo_negocios set club_sucursal_id = 'suc-quilla' where id = $1`, [negocio]);
olvidarClub();
const ana = await chat('59170000001', 'Ana');
await escribe(ana.conv, '¿Qué horarios hay de ajedrez y cuánto cuesta?');
avanzar(MIN);
responder = (sistema) => {
  assert.match(sistema, /HORARIOS, CUPOS Y PRECIOS EN VIVO/);
  assert.doesNotMatch(sistema, /YA ES DEL CLUB/, 'Ana no tiene hijos en el club');
  assert.match(sistema, /- Ajedrez: Lunes\/Miércoles\/Viernes · 16:00 a 17:00 \(hay cupo\); Sábado · 10:00 a 11:00 \(LLENO\)/);
  assert.match(sistema, /- Dibujo y Pintura: Lunes\/Miércoles\/Viernes · 17:00 a 18:00 \(quedan 2 cupos\)/);
  assert.match(sistema, /Lunes\/Miércoles\/Viernes, 12 clases al mes: 1 curso Bs 180 · 2 cursos Bs 299 · 3 cursos Bs 380/);
  return { resumen: 'Pregunta horarios', puede_responder: true, respuesta: 'Ajedrez: lunes, miércoles y viernes de 16:00 a 17:00 (Bs 180 al mes). El sábado está lleno.' };
};
await leerPendientes(await config());
await salida();
assert.match(a('59170000001').at(-1)!.texto, /16:00 a 17:00/);
paso('la IA responde con los horarios, cupos y precios de tu sistema, en vivo (y sabe qué grupo está lleno)');

// La mamá de un alumno pregunta por su hijo: la IA ve sus datos (solo los de su mismo celular).
const rosa = await chat('59170000009', 'Rosa');
await escribe(rosa.conv, '¿A qué hora es la clase de mi hijo y cuánto debo?');
avanzar(MIN);
let vioFamilia = '';
responder = (sistema) => {
  vioFamilia = sistema;
  return { resumen: 'Pregunta por su hijo', puede_responder: true, respuesta: 'Leo tiene Ajedrez lunes, miércoles y viernes de 16:00 a 17:00; queda un saldo de Bs 50.' };
};
await leerPendientes(await config());
assert.match(vioFamilia, /ESTE CLIENTE YA ES DEL CLUB/);
assert.match(vioFamilia, /Papá, mamá o tutor: Rosa Quispe\n- Leo Quispe \(sucursal Quillacollo\)\n  · Ajedrez · Lunes\/Miércoles\/Viernes 16:00 a 17:00 · debe saldo · pagado hasta 13\/01\/2027 · saldo Bs 50/);
assert.ok(club.consultas.some((q) => q.fn === 'crm_estudiantes_por_celular' && q.p_celular === '70000009'));
await salida();
paso('si quien escribe ya tiene hijos en el club, la IA ve sus cursos, horario, hasta cuándo pagó y su saldo');

// ---------- 3. Pagó: se confirma y se le piden solo los datos que faltan ----------
await escribe(ana.conv, 'Quiero inscribir a mi hijo Juan Pérez Rojas en ajedrez lunes miércoles y viernes a las 4');
await foto(ana.conv, 'ana.jpg');
avanzar(5_000);
comprobante = { es_comprobante: true, monto: 180, moneda: 'BOB', fecha: hoyLP() + ' 00:00', transaccion: 'TX-777', destinatario: 'GUSTAVO HERBAS', cuenta_destino: null, senales_edicion: [], confianza: 0.95 };
let leido = '';
datosClub = (usuario, sistema) => {
  leido = usuario;
  assert.match(sistema, /- k1: Ajedrez · Lunes\/Miércoles\/Viernes · 16:00 a 17:00/);
  assert.doesNotMatch(sistema, /Sábado · 10:00/, 'los grupos llenos no se ofrecen');
  return { tutor: null, estudiantes: [{ nombre: 'Juan Pérez Rojas', fecha_nacimiento: null, grupo: 'k1' }] };
};
await revisarPagos(await config());
assert.match(leido, /Cliente: Quiero inscribir a mi hijo Juan Pérez Rojas/, 'lee lo que dijo antes de pagar');
let p = await pagoDe(ana.contacto);
assert.equal(p.estado, 'datos', p.motivo);
assert.equal(p.club.estudiantes[0].grupo, 'g1');
await salida();
const aAna = a('59170000001');
assert.match(aAna.at(-2)!.texto, /Recibimos tu pago de Bs 180/);
assert.match(aAna.at(-1)!.texto, /• Nombre del papá, mamá o tutor\n• Fecha de nacimiento de Juan$/);
assert.doesNotMatch(aAna.at(-1)!.texto, /Curso y horario/, 'el curso ya lo había dicho');
paso('pagó: se confirma solo y se le piden solo los datos que faltan (el curso y horario los dijo antes)');

// ---------- 4. Manda sus datos: la reserva queda en tu sistema ----------
await escribe(ana.conv, 'Soy María Rojas, Juan nació el 15 de marzo de 2017');
avanzar(40_000);
datosClub = () => ({ tutor: 'María Rojas', estudiantes: [{ nombre: null, fecha_nacimiento: '2017-03-15', grupo: null }] });
await revisarPagos(await config());
p = await pagoDe(ana.contacto);
assert.equal(p.estado, 'reservado', p.motivo);
assert.equal(club.reservas.length, 1);
const res = club.reservas[0];
assert.equal(res.id, p.club_reserva_id);
assert.equal(res.branch_id, 'suc-quilla');
assert.equal(res.tipo, 'inscripcion');
assert.equal(res.total_sugerido, 180);
assert.equal(res.pago_qr, 180);
assert.equal(res.foto_qr, `vend-1/${res.id}.jpg`);
assert.deepEqual(club.fotos, [`vend-1/${res.id}.jpg`], 'la foto del comprobante sube a "reservas"');
assert.deepEqual(res.datos.tutor, { nombre: 'María Rojas', celular: '70000001', celular2: null });
const est = res.datos.estudiantes[0];
assert.equal(est.nombre, 'Juan Pérez Rojas');
assert.equal(est.fecha_nacimiento, '2017-03-15');
assert.ok(est.edad >= 9);
assert.deepEqual({ ...est.cursos[0], fecha_inicio: undefined }, { group_id: 'g1', course_id: 'c-aj', curso: 'Ajedrez', horario: 'Lunes/Miércoles/Viernes · 16:00 a 17:00', fecha_inicio: undefined, meses: 1, precio: null });
assert.ok([1, 3, 5].includes(new Date(est.cursos[0].fecha_inicio + 'T12:00:00Z').getUTCDay()), 'empieza en su próximo día de clase');
assert.match(res.nota, /pagó Bs 180 por QR, transacción TX777/);
await salida();
assert.match(a('59170000001').at(-1)!.texto, /Ya tenemos todo para la inscripción en Ajedrez \(Lunes\/Miércoles\/Viernes · 16:00 a 17:00\)/);
assert.match(a('59179999999').at(-1)!.texto, /quedó en "Reservas de vendedores" de tu sistema del club/);
paso('con sus datos completos, la reserva queda en tu sistema (tutor, niño, curso, horario, total, pago y foto) y te avisa');

// ---------- 5. La confirmas en tu sistema: recibe el link y su comprobante ----------
club.estados.set(res.id, 'aprobada');
avanzar(3 * MIN);
await revisarPagos(await config());
p = await pagoDe(ana.contacto);
assert.equal(p.estado, 'inscrito');
assert.deepEqual(club.consultas.at(-1), { fn: 'crm_comprobantes_por_celular', p_celular: '70000001', p_desde: new Date(p.creado_en).toISOString() }, 'busca el comprobante con el celular del chat (sin 591)');
assert.equal(p.club.comprobante_listo, undefined, 'tu sistema todavía no subió el comprobante: se sigue buscando');
await salida();
assert.match(a('59170000001').at(-1)!.texto, /Ya estás inscrito en Ajedrez \(Lunes\/Miércoles\/Viernes · 16:00 a 17:00\)! 🎉[\s\S]*https:\/\/chat\.whatsapp\.com\/CLUB/);
paso('cuando la confirmas en tu sistema, le llega el link del grupo');

// El comprobante llega a tu sistema (la secretaria sincroniza): a los 10 minutos se le manda el PDF.
const linea = (estudiante: string) => ({ estudiante, numeroInscrito: 'Q1-0001', curso: 'Ajedrez', grupo: 'Lunes/Miércoles/Viernes 16:00 a 17:00', periodoInicio: '2026-12-14', periodoFin: '2027-01-13', clases: 12, total: 180, pagadoAntes: 0, pagadoAhora: 180, saldo: 0, pagoId: 'pago-1' });
club.comprobantes.push({
  id: '00000000-0000-4000-8000-000000000c01', numero: 'Q1-R000501', tipo: 'inscripcion', emitido_en: iso(reloj.ahora),
  contenido: { version: 1, tipo: 'inscripcion', numero: 'Q1-R000501', emitidoEn: iso(reloj.ahora), sucursal: { nombre: 'Quillacollo', direccion: null, whatsapp: null, telefonos: [], grupoWhatsapp: 'https://chat.whatsapp.com/CLUB' }, cobradoPor: 'WhatsApp SígueloCRM', metodo: 'qr', tutor: { nombre: 'María Rojas', celular: '70000001' }, lineas: [linea('Juan Pérez Rojas')], totalPagado: 180, saldoTotal: 0 },
});
const antesPdf = enviados.length;
avanzar(4 * MIN);
await revisarPagos(await config());
await salida();
assert.equal(enviados.length, antesPdf, 'no se busca de nuevo antes de 10 minutos');
avanzar(7 * MIN);
await revisarPagos(await config());
p = await pagoDe(ana.contacto);
assert.equal(p.club.comprobante_listo, true);
assert.deepEqual(p.club.comprobantes, ['00000000-0000-4000-8000-000000000c01']);
await salida();
const [texto, pdf] = a('59170000001').slice(-2);
assert.match(texto.texto, /^Hola María, le enviamos su comprobante N\.º Q1-R000501 de Club Infinity Chess \(Quillacollo\)\.\nPagado: Bs 180,00\./);
assert.match(texto.texto, /aprendizaje de Juan! 🎉/);
assert.match(pdf.documento, /^https:\/\/falso\/storage\/v1\/object\/public\/media\/comprobantes\/.+\/Comprobante-Q1-R000501\.pdf$/);
const archivo = subidos.get(pdf.documento.replace('https://falso/storage/v1/object/public/', ''));
assert.equal(archivo.tipo, 'application/pdf');
assert.equal(Buffer.from(archivo.datos).subarray(0, 5).toString(), '%PDF-', 'es el PDF del comprobante');
assert.ok(archivo.datos.length < 300_000, `el PDF es liviano (${archivo.datos.length} bytes)`);
const consultasAntes = club.consultas.length;
avanzar(15 * MIN);
await revisarPagos(await config());
assert.equal(club.consultas.length, consultasAntes, 'ya mandado, no se vuelve a buscar');
paso('cuando tu sistema tiene el comprobante, le llega el PDF (el mismo que imprime la secretaria) con su mensaje, una sola vez');

// ---------- 6. Si la rechazas en tu sistema, queda para revisar ----------
const beto = await chat('59170000002', 'Beto');
await escribe(beto.conv, 'Quiero inscribir a Lucía Vargas, nació el 2016-08-01, dibujo lunes miércoles viernes 17:00. Soy Pedro Vargas');
await foto(beto.conv, 'beto.jpg');
avanzar(5_000);
comprobante = { ...comprobante, transaccion: 'TX-888' };
datosClub = () => ({ tutor: 'Pedro Vargas', estudiantes: [{ nombre: 'Lucía Vargas', fecha_nacimiento: '2016-08-01', grupo: 'k2' }] });
await revisarPagos(await config());
p = await pagoDe(beto.contacto);
assert.equal(p.estado, 'reservado', 'con todo en la conversación, la reserva sale de una');
const res2 = club.reservas[1];
assert.equal(res2.datos.estudiantes[0].cursos[0].curso, 'Dibujo y Pintura');
club.estados.set(res2.id, 'rechazada');
avanzar(3 * MIN);
await revisarPagos(await config());
p = await pagoDe(beto.contacto);
assert.equal(p.estado, 'revisar');
assert.match(p.motivo, /se rechazó en el club: la familia no vino/);
paso('si ya dijo todo antes de pagar, la reserva sale de una; si la rechazas en tu sistema, queda para revisar');

// ---------- 7. Recibos de papel del club ----------
{
  const recibo = async (tel: string, nombre: string, numero: string | null, extra: Record<string, unknown> = {}) => {
    const x = await chat(tel, nombre);
    await foto(x.conv, `${tel}.jpg`);
    avanzar(5_000);
    comprobante = { es_comprobante: false, es_recibo_club: true, numero_recibo: numero, monto: 180, moneda: 'BOB', fecha: null, transaccion: null, destinatario: null, senales_edicion: [], confianza: 0.9, ...extra };
    await revisarPagos(await config());
    await salida();
    return { ...x, pago: await pagoDe(x.contacto) };
  };
  const reservas = club.reservas.length;
  const carla = await recibo('59170000011', 'Carla Mendoza', 'q1-r000777');
  assert.equal(carla.pago.estado, 'inscrito', carla.pago.motivo);
  assert.match(carla.pago.motivo, /Recibo del club Q1-R000777 verificado en tu sistema \(sucursal Quillacollo, Leo Quispe\)/);
  assert.equal(Number(carla.pago.monto), 180);
  assert.ok(carla.pago.oportunidad_id, 'queda la venta ganada');
  assert.equal(a('59170000011').at(-1)!.texto, '¡Gracias, Carla! Vimos tu recibo N.º Q1-R000777 de nuestra sucursal Quillacollo: ya está registrado ✅ (Leo Quispe)');
  assert.ok(club.consultas.some((q) => q.fn === 'crm_verificar_recibo' && q.p_numero === 'Q1-R000777'));
  assert.equal(club.reservas.length, reservas, 'ya pagó en la sucursal: no se hace otra reserva');
  paso('un recibo de papel del club que está en tu sistema: venta ganada y se le agradece (sin otra reserva)');

  const dani = await recibo('59170000012', 'Dani', 'Q1-R999999');
  assert.equal(dani.pago.estado, 'revisar');
  assert.match(dani.pago.motivo, /Recibo del club Q1-R999999 que NO está en tu sistema/);
  assert.match(a('59170000012').at(-1)!.texto, /Lo estamos revisando/);
  assert.match(a('59179999999').at(-1)!.texto, /mandó un recibo del club para revisar/);
  const eva = await recibo('59170000013', 'Eva', null);
  assert.equal(eva.pago.estado, 'revisar');
  assert.match(eva.pago.motivo, /sin número legible/);
  assert.match(a('59170000013').at(-1)!.texto, /¿De qué sucursal es \(dónde pagaste\)\?/);
  const fer = await recibo('59170000014', 'Fer', 'Q1-R000777', { senales_edicion: ['números desalineados'] });
  assert.equal(fer.pago.estado, 'revisar');
  assert.match(fer.pago.motivo, /se ve editada\. Señales de edición: números desalineados/);
  assert.notEqual(dani.pago.estado, 'rechazado');
  paso('un recibo que no está en tu sistema, sin número o que se ve editado queda para revisar (nunca se rechaza solo); si no hay número, se le pregunta la sucursal');

  await pg.query(`update siguelo_pagos set accion = 'confirmar' where id = $1`, [dani.pago.id]);
  await revisarPagos(await config());
  await salida();
  const d2 = await pagoDe(dani.contacto);
  assert.equal(d2.estado, 'inscrito');
  assert.match(d2.motivo, /confirmado a mano/);
  assert.equal(club.reservas.length, reservas, 'confirmar un recibo no crea una reserva en el club');
  assert.match(a('59170000012').at(-1)!.texto, /Vimos tu recibo N\.º Q1-R999999: ya está registrado ✅/);
  avanzar(5 * MIN);
  await foto(carla.conv, 'carla-otra-vez.jpg');
  avanzar(5_000);
  await revisarPagos(await config());
  const otra = await pagoDe(carla.contacto);
  assert.notEqual(otra.id, carla.pago.id);
  assert.equal(otra.estado, 'no_es', 'si vuelve a mandar el mismo recibo no se registra dos veces');
  paso('si confirmas un recibo a mano, queda registrado sin reserva; el mismo recibo dos veces no se cuenta doble');
}

// ---------- 8. Lo que registras directo en tu sistema: comprobante y link del grupo ----------
{
  const { avisarInscripcionesClub, atiendeElClub, VACACIONES } = await import(R + 'club/avisos.ts');
  // Cuándo atiende el club (La Paz, UTC−4): en vacaciones de lunes a sábado de 8 a 19; en clases,
  // lunes, miércoles y viernes de 14 a 19 y sábado de 9 a 12.
  const lp = (f: string) => Date.parse(`${f}:00-04:00`);
  const zona = 'America/La_Paz';
  for (const [f, si] of [
    ['2026-12-12T08:00', true], ['2026-12-12T18:59', true], ['2026-12-12T19:00', false], ['2026-12-12T07:59', false],
    ['2026-12-13T10:00', false], // domingo
    ['2027-01-30T10:00', true], // sábado, todavía vacaciones
    ['2027-02-01T10:00', false], ['2027-02-01T14:00', true], ['2027-02-01T18:59', true], ['2027-02-01T19:00', false], // lunes de clases
    ['2027-02-02T15:00', false], // martes
    ['2027-02-03T14:30', true], ['2027-02-05T16:00', true], // miércoles y viernes
    ['2027-02-06T09:00', true], ['2027-02-06T11:59', true], ['2027-02-06T12:00', false], ['2027-02-06T08:59', false], // sábado
  ] as const) assert.equal(atiendeElClub(lp(f), zona), si, f);
  // Para lo que sigue, como en vacaciones (de lunes a sábado de 8 a 19) sea la fecha que sea.
  VACACIONES.splice(0, VACACIONES.length, { desde: '2000-01-01', hasta: '2999-12-31' });
  const horaLP = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', hourCycle: 'h23' }).format(new Date(reloj.ahora)));
  const domingo = () => new Intl.DateTimeFormat('en-US', { timeZone: zona, weekday: 'short' }).format(new Date(reloj.ahora)) === 'Sun';
  // A la hora en punto, pero nunca para atrás (si el reloj retrocede, la fila de envío espera "hasta después").
  const hastaLas = (h: number) => {
    const inicio = reloj.ahora;
    while (horaLP() !== h || domingo() || reloj.ahora - (reloj.ahora % (60 * MIN)) <= inicio) avanzar(30 * MIN);
    reloj.ahora -= reloj.ahora % (60 * MIN);
  };
  hastaLas(10);
  const consultasDe = () => club.consultas.filter((q) => q.fn === 'crm_comprobantes_nuevos').length;
  // Algo registrado ANTES de activarlo no se manda.
  const inscripcion = (id: string, numero: string, sucursal: string, tutor: { nombre: string; celular: string } | null, estudiante: string) => ({
    id, numero, tipo: 'inscripcion', branch_id: sucursal, emitido_en: iso(reloj.ahora), registrado_en: iso(reloj.ahora),
    contenido: { version: 1, tipo: 'inscripcion', numero, emitidoEn: iso(reloj.ahora), sucursal: { nombre: sucursal === 'suc-quilla' ? 'Quillacollo' : 'Cercado', direccion: null, whatsapp: null, telefonos: [], grupoWhatsapp: sucursal === 'suc-quilla' ? 'https://chat.whatsapp.com/GRUPO-QUILLA' : null }, cobradoPor: 'Secretaria Ficticia', metodo: 'efectivo', tutor, lineas: [linea(estudiante)], totalPagado: 180, saldoTotal: 0 },
  });
  club.nuevos.push(inscripcion('00000000-0000-4000-8000-000000000600', 'Q1-R000600', 'suc-quilla', { nombre: 'Papá Antiguo', celular: '70000020' }, 'Niño Antiguo'));
  avanzar(1_000);
  await avisarInscripcionesClub(empresa);
  assert.equal(consultasDe(), 0, 'la primera vez solo anota desde cuándo mira');

  avanzar(MIN);
  club.nuevos.push(
    inscripcion('00000000-0000-4000-8000-000000000601', 'Q1-R000601', 'suc-quilla', { nombre: 'Gina Torrico', celular: '70000021' }, 'Pablo Torrico'),
    inscripcion('00000000-0000-4000-8000-000000000602', 'C1-R000602', 'suc-cercado', { nombre: 'Hugo Paz', celular: '70000022' }, 'Sara Paz'),
    inscripcion('00000000-0000-4000-8000-000000000603', 'Q1-R000603', 'suc-quilla', null, 'Alumno Sin Tutor'),
    { ...club.comprobantes[0], branch_id: 'suc-quilla', registrado_en: iso(reloj.ahora) },
  );
  const antes = enviados.length;
  avanzar(3 * MIN);
  await avisarInscripcionesClub(empresa);
  await salida();
  assert.equal(consultasDe(), 1);
  const aGina = a('59170000021');
  assert.equal(aGina.length, 3, JSON.stringify(aGina));
  assert.match(aGina[0].texto, /^Hola Gina, le enviamos su comprobante N\.º Q1-R000601 de Club Infinity Chess \(Quillacollo\)/);
  assert.match(aGina[1].documento, /Comprobante-Q1-R000601\.pdf$/);
  assert.equal(aGina[2].texto, 'Y aquí está el grupo de WhatsApp de nuestra sucursal Quillacollo, para que estés al tanto de todo 👇\nhttps://chat.whatsapp.com/GRUPO-QUILLA');
  assert.equal(aGina[0].linea, L1, 'sale del número de su sucursal');
  assert.equal(a('59170000020').length, 0, 'lo registrado antes de activarlo no se manda');
  assert.equal(a('59170000022').length, 0, 'una sucursal sin número en el CRM no manda nada');
  assert.equal(enviados.length - antes, 3, 'ni al que no tiene tutor, ni otra vez a Ana (su comprobante ya se mandó por la reserva)');
  const gina = await uno(`select id, nombre from contactos where empresa_id = $1 and telefono = '59170000021'`, [empresa]);
  assert.equal(gina.nombre, 'Gina Torrico', 'queda como contacto con su nombre');
  const anotados = (await pg.query(`select comprobante_id, origen from siguelo_club_enviados order by comprobante_id`)).rows;
  assert.deepEqual(anotados.map((r: any) => `${r.comprobante_id}:${r.origen}`), ['00000000-0000-4000-8000-000000000601:registro', '00000000-0000-4000-8000-000000000c01:reserva']);

  avanzar(3 * MIN);
  await avisarInscripcionesClub(empresa);
  await salida();
  assert.equal(consultasDe(), 2);
  assert.equal(a('59170000021').length, 3, 'cada comprobante se manda una sola vez');
  // Gina renueva al mes siguiente: comprobante sí, el link del grupo ya no.
  club.nuevos.push(inscripcion('00000000-0000-4000-8000-000000000604', 'Q1-R000604', 'suc-quilla', { nombre: 'Gina Torrico', celular: '70000021' }, 'Pablo Torrico'));
  avanzar(3 * MIN);
  await avisarInscripcionesClub(empresa);
  await salida();
  const renovo = a('59170000021').slice(3);
  assert.equal(renovo.length, 2, JSON.stringify(renovo));
  assert.match(renovo[0].texto, /Q1-R000604/);
  assert.match(renovo[1].documento, /Comprobante-Q1-R000604\.pdf$/);

  // Pagos (mensualidad, completar un saldo) y compras: comprobante sí, link del grupo no.
  const comoTipo = (x: any, tipo: string) => ({ ...x, tipo, contenido: { ...x.contenido, tipo } });
  club.nuevos.push(
    comoTipo(inscripcion('00000000-0000-4000-8000-000000000605', 'Q1-R000605', 'suc-quilla', { nombre: 'Iván Soria', celular: '70000023' }, 'Leo Soria'), 'pago'),
    comoTipo(inscripcion('00000000-0000-4000-8000-000000000606', 'Q1-R000606', 'suc-quilla', { nombre: 'Julia Vega', celular: '70000024' }, 'Mia Vega'), 'venta'),
  );
  avanzar(MIN);
  await avisarInscripcionesClub(empresa);
  await salida();
  for (const [tel, num] of [['59170000023', 'Q1-R000605'], ['59170000024', 'Q1-R000606']]) {
    const m = a(tel);
    assert.equal(m.length, 2, JSON.stringify(m));
    assert.match(m[0].texto, new RegExp(num));
    assert.match(m[1].documento, new RegExp(`Comprobante-${num}\\.pdf$`));
  }
  const notas = (await pg.query(`select texto from siguelo_registro where texto like 'Pago registrado%' or texto like 'Compra registrada%' order by texto`)).rows.map((r: any) => r.texto);
  assert.equal(notas.length, 2, JSON.stringify(notas));

  // En vacaciones el club usa otra sucursal ("Quillacollo Vacaciones"): sale del número de Quillacollo, por el nombre.
  await pg.query(`update siguelo_negocios set sucursal = 'Quillacollo' where id = $1`, [negocio]);
  const deVacaciones = inscripcion('00000000-0000-4000-8000-000000000608', 'QV-R000608', 'suc-quilla-vac', { nombre: 'Nora Rojas', celular: '70000026' }, 'Luz Rojas');
  deVacaciones.contenido.sucursal = { ...deVacaciones.contenido.sucursal, nombre: 'Quillacollo Vacaciones', grupoWhatsapp: 'https://chat.whatsapp.com/GRUPO-VACACIONES' };
  club.nuevos.push(deVacaciones);
  avanzar(MIN);
  await avisarInscripcionesClub(empresa);
  await salida();
  const aNora = a('59170000026');
  assert.equal(aNora.length, 3, JSON.stringify(aNora));
  assert.equal(aNora[0].linea, L1, 'del número de Quillacollo');
  assert.match(aNora[2].texto, /GRUPO-VACACIONES/);
  // Si el nombre no se parece a ninguna sucursal del CRM, no se adivina.
  const otra = inscripcion('00000000-0000-4000-8000-000000000609', 'X1-R000609', 'suc-otra', { nombre: 'Olga Paz', celular: '70000027' }, 'Ema Paz');
  otra.contenido.sucursal = { ...otra.contenido.sucursal, nombre: 'Sacaba' };
  club.nuevos.push(otra);
  avanzar(MIN);
  await avisarInscripcionesClub(empresa);
  await salida();
  assert.equal(a('59170000027').length, 0, 'una sucursal que no está en el CRM no manda nada');

  // Fuera del horario no consulta; lo registrado de noche sale a las 8:00 del día siguiente que atiende.
  hastaLas(19);
  const consultasAntes = consultasDe();
  club.nuevos.push(inscripcion('00000000-0000-4000-8000-000000000607', 'Q1-R000607', 'suc-quilla', { nombre: 'Rosa Mamani', celular: '70000025' }, 'Tito Mamani'));
  avanzar(30 * MIN);
  await avisarInscripcionesClub(empresa);
  hastaLas(7);
  avanzar(59 * MIN);
  await avisarInscripcionesClub(empresa);
  assert.equal(consultasDe(), consultasAntes, 'de 19:00 a 8:00 no consulta nada');
  assert.equal(a('59170000025').length, 0);
  avanzar(MIN); // 8:00
  await avisarInscripcionesClub(empresa);
  await salida();
  assert.equal(consultasDe(), consultasAntes + 1);
  assert.equal(a('59170000025').length, 3, 'lo de la noche le llega a las 8:00, con el link del grupo');
  paso('lo que registras directo en tu sistema (inscripciones, pagos y compras): al papá o mamá le llega su comprobante en PDF (y al inscribirse, el link del grupo), desde el número de su sucursal, una sola vez, solo mientras atiende el club (vacaciones: lunes a sábado 8–19; clases: lunes, miércoles y viernes 14–19 y sábado 9–12); "Quillacollo Vacaciones" sale del número de Quillacollo');
}

// ---------- 9. Sin el permiso «Consultas del CRM», el CRM sigue como antes ----------
{
  const { configClub } = await import(R + 'club/club.ts');
  const { comprobantesPorCelular, verificarRecibo, celularDeChat } = await import(R + 'club/consultas.ts');
  const cfg = (await configClub(empresa))!;
  club.permisoCrm = false;
  assert.equal(await comprobantesPorCelular(cfg, '70000001', iso(reloj.ahora)), null);
  assert.equal(await verificarRecibo(cfg, 'Q1-R000501'), null);
  club.permisoCrm = true;
  assert.equal(celularDeChat('59170000001@s.whatsapp.net'), '70000001');
  assert.equal(celularDeChat('5491122334455@s.whatsapp.net'), '5491122334455');
  paso('sin el permiso «Consultas del CRM» las consultas devuelven nada (sin romper) y el celular del chat se lee sin el 591');
}

// ---------- 10. Recordatorio de saldo pendiente antes de la clase ----------
{
  const { recordarSaldosClub, horaDeEnvio, mensajeSaldo, olvidarSaldos } = await import(R + 'club/saldos.ts');
  for (const [clase, envio] of [['09:30', '08:00'], ['15:00', '10:00'], ['08:00', '07:00'], ['11:00', '09:30'], ['07:30', '07:00'], ['18:00', '10:00']])
    assert.equal(horaDeEnvio(clase), envio, `clase ${clase}`);
  const zona = 'America/La_Paz';
  const horaLP = () => new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(reloj.ahora));
  const domingo = () => new Intl.DateTimeFormat('en-US', { timeZone: zona, weekday: 'short' }).format(new Date(reloj.ahora)) === 'Sun';
  const hasta = (hhmm: string) => { reloj.ahora -= reloj.ahora % MIN; while (horaLP() !== hhmm || domingo()) avanzar(MIN); };
  const consultas = () => club.consultas.filter((q) => q.fn === 'crm_saldos_del_dia').length;
  const familia = (celular: string, tutor: string, primera: string, cursos: [string, string, number, boolean][], sucursal = 'suc-quilla') => ({
    celular, tutor, branch_id: sucursal, sucursal: sucursal === 'suc-quilla' ? 'Quillacollo' : 'Cercado', primera_clase: primera,
    saldo: cursos.reduce((t, k) => t + k[2], 0),
    cursos: cursos.map(([estudiante, curso, saldo, hoy]) => ({ estudiante, numero: null, curso, dias: [1, 2, 3, 4, 5, 6], hora_inicio: primera, saldo, clase_hoy: hoy })),
  });
  club.saldos = [
    familia('70000030', 'Marta Rojas Vda.', '09:30', [['Luis Rojas', 'Ajedrez', 100, true], ['Ana Rojas', 'Robótica', 50, false]]),
    familia('70000031', 'Pedro Gil', '15:00', [['Tomás Gil', 'Ajedrez', 80, true]]),
    familia('70000032', 'Eva Cruz', '08:00', [['Noa Cruz', 'Dibujo', 60.5, true]]),
    familia('70000033', 'Raúl Soto', '15:00', [['Iris Soto', 'Inglés', 120, true]]),
    familia('70000034', 'Lía Paz', '09:00', [['Bruno Paz', 'Ajedrez', 70, true]], 'suc-cercado'),
  ];
  olvidarSaldos();
  hasta('06:59');
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000032').length, 0, 'antes de su hora no sale');
  avanzar(MIN); // 7:00
  await recordarSaldosClub(empresa, zona);
  await salida();
  const aEva = a('59170000032');
  assert.equal(aEva.length, 1, 'clase a las 8:00 → sale a las 7:00');
  assert.match(aEva[0].texto, /^¡Hola Eva! 👋 Le saludamos de Club Infinity Chess \(Quillacollo\)\./);
  assert.match(aEva[0].texto, /saldo pendiente de \*Bs 60\.50\*:\n• Noa — Dibujo: Bs 60\.50/);
  assert.match(aEva[0].texto, /pasando por nuestras oficinas o el día de su clase \(hoy a las 8:00\)/);
  assert.equal(aEva[0].linea, L1, 'sale del número de su sucursal');
  hasta('07:59');
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000030').length, 0);
  avanzar(MIN); // 8:00
  await recordarSaldosClub(empresa, zona);
  await salida();
  const aMarta = a('59170000030');
  assert.equal(aMarta.length, 1, 'clase a las 9:30 → sale a las 8:00');
  assert.equal(aMarta[0].texto, mensajeSaldo(club.saldos[0]));
  assert.match(aMarta[0].texto, /saldo pendiente de \*Bs 150\*:\n• Luis — Ajedrez: Bs 100\n• Ana — Robótica: Bs 50\n/, 'con todo lo que debe la familia');
  assert.match(aMarta[0].texto, /hoy a las 9:30/);
  avanzar(5 * MIN);
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000030').length, 1, 'una sola vez al día');
  assert.equal(a('59170000032').length, 1);
  assert.equal(a('59170000034').length, 0, 'una sucursal sin número en el CRM no manda nada');
  // Llega alguien cuya clase ya empezó: tarde, ya no se le manda.
  club.saldos.push(familia('70000035', 'Iván Mendoza', '07:30', [['Gael Mendoza', 'Ajedrez', 40, true]]));
  olvidarSaldos();
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000035').length, 0, 'si la clase ya empezó, no sale');
  // Pedro paga a las 9:58; la lista que se pidió a las 9:55 todavía lo tiene, pero justo antes de mandar se vuelve a preguntar.
  hasta('09:55');
  await recordarSaldosClub(empresa, zona);
  club.saldos = club.saldos.filter((f) => f.celular !== '70000031');
  hasta('10:00');
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000031').length, 0, 'si pagó antes de su hora, no le llega');
  assert.equal(a('59170000033').length, 1, 'clase a las 15:00 → sale a las 10:00');
  const notas = (await pg.query(`select texto from siguelo_registro where texto like 'Recordatorio de saldo%' order by texto`)).rows.map((r: any) => r.texto);
  assert.ok(notas.includes('Recordatorio de saldo pendiente (Bs 150, Luis, Ana) antes de su clase de las 9:30 · pasó a "Venta Ganada".'), JSON.stringify(notas));
  const contacto = await uno(`select nombre from contactos where empresa_id = $1 and telefono = '59170000030'`, [empresa]);
  assert.equal(contacto.nombre, 'Marta Rojas Vda.', 'queda como contacto');
  // Es una familia del club: pasa a la etapa ganada (sin reactivaciones ni remarketing de venta).
  const etapaMarta = await uno(`select e.tipo from contactos c join etapas_venta e on e.id = c.etapa_id where c.empresa_id = $1 and c.telefono = '59170000030'`, [empresa]);
  assert.equal(etapaMarta?.tipo, 'ganada', 'el recordatorio de saldo la deja en la etapa ganada');
  assert.ok(consultas() <= 12, `pocas consultas al club (${consultas()})`);

  // Al día siguiente (otro día de clase) se repite, hasta que pague.
  avanzar(60 * MIN);
  hasta('08:00');
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000030').length, 2, 'cada día de clase, hasta que pague');
  // Apagado (recordar_saldo = false): no manda nada.
  await pg.query(`update siguelo_club_avisos set recordar_saldo = false where empresa_id = $1`, [empresa]);
  avanzar(60 * MIN);
  hasta('08:00');
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000030').length, 2, 'apagado no manda');
  await pg.query(`update siguelo_club_avisos set recordar_saldo = true where empresa_id = $1`, [empresa]);
  // Sin el permiso «Consultas del CRM», no manda ni se rompe.
  club.permisoCrm = false;
  olvidarSaldos();
  avanzar(60 * MIN);
  hasta('08:00');
  await recordarSaldosClub(empresa, zona);
  await salida();
  assert.equal(a('59170000030').length, 2, 'sin el permiso no manda');
  club.permisoCrm = true;
  // Sin tope de cantidad: 60 familias con clase a las 15:00 → a las 10:00 les llega a todas.
  const vaciar = async () => {
    for (let i = 0; i < 200; i++) {
      const { rows } = await pg.query(`select count(*)::int n from siguelo_ia_salida where estado = 'pendiente'`);
      if (!rows[0].n) break;
      await procesarSalida(await config());
      avanzar(3000);
    }
  };
  const muchas = Array.from({ length: 60 }, (_, i) => familia(`7100${String(i).padStart(4, '0')}`, `Tutor ${i}`, '15:00', [[`Niño ${i}`, 'Ajedrez', 50, true]]));
  club.saldos = muchas;
  olvidarSaldos();
  avanzar(60 * MIN);
  hasta('10:00');
  await recordarSaldosClub(empresa, zona);
  await vaciar();
  assert.equal(muchas.filter((f) => a(`591${f.celular}`).length === 1).length, 60, 'les llega a las 60 familias, sin tope');
  // El número estaba desconectado: no salió, y se vuelve a dejar apenas se reconecta (antes de la clase).
  club.saldos = [familia('70000036', 'Sara Vela', '16:00', [['Teo Vela', 'Ajedrez', 90, true]])];
  olvidarSaldos();
  avanzar(60 * MIN);
  hasta('10:00');
  // (el WhatsApp falso tal como lo carga el servidor: el import de arriba es otra copia)
  const linea = (await import(new URL('./mock-sesiones.mjs', import.meta.url).href)).linea;
  linea.activa = false;
  await recordarSaldosClub(empresa, zona);
  await vaciar();
  avanzar(31 * MIN);
  await procesarSalida(await config());
  const caido = await uno(`select estado, motivo from siguelo_ia_salida where telefono = '59170000036'`);
  assert.equal(caido.estado, 'error', 'con el número desconectado no sale');
  linea.activa = true;
  avanzar(MIN);
  await recordarSaldosClub(empresa, zona);
  await vaciar();
  assert.equal(a('59170000036').length, 1, 'al reconectarse el número, sale');
  avanzar(5 * MIN);
  await recordarSaldosClub(empresa, zona);
  await vaciar();
  assert.equal(a('59170000036').length, 1, 'y una sola vez');
  paso('recordatorio de saldo: cada día de clase, hora y media antes de la primera clase (como tarde 10:00, no antes de 7:00), con lo que debe cada niño; una vez al día, hasta que pague; si paga antes de su hora no le llega; se apaga con recordar_saldo; sin tope de cantidad (60 familias a la vez); si el número estaba desconectado, sale al reconectarse');
}

// ---------- 11. 3 faltas seguidas (al papá o mamá) y fin de mensualidad (al profesor) ----------
{
  const { avisosAsistenciaClub, mensajeFaltas, mensajeProfesor, olvidarAsistencia, fechaCorta } = await import(R + 'club/asistencia.ts');
  const zona = 'America/La_Paz';
  const horaLP = () => new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(reloj.ahora));
  const hasta = (hhmm: string) => { reloj.ahora -= reloj.ahora % MIN; while (horaLP() !== hhmm) avanzar(MIN); };
  const vaciar = async () => {
    for (let i = 0; i < 50; i++) {
      const { rows } = await pg.query(`select count(*)::int n from siguelo_ia_salida where estado = 'pendiente'`);
      if (!rows[0].n) break;
      await procesarSalida(await config());
      avanzar(3000);
    }
  };
  const vuelta = async () => {
    olvidarAsistencia();
    await avisosAsistenciaClub(empresa, zona);
    await vaciar();
  };
  assert.equal(fechaCorta('2027-01-08'), 'viernes 8/1');
  const falta = (enrollment: string, desde: string, fechas: string[], celular = '70000040') => ({
    enrollment_id: enrollment, racha_desde: desde, faltas: fechas.length, fechas, estudiante: 'Leo Quispe Rojas', numero: 'Q1-0040', curso: 'Ajedrez',
    dias: [1, 3, 5], hora_inicio: '16:00', branch_id: 'suc-quilla', sucursal: 'Quillacollo', celular, tutor: 'Rosa Quispe',
  });
  club.faltas = [falta('e-40', '2027-01-04', ['2027-01-04', '2027-01-06', '2027-01-08'])];
  const est = (period: string, nombre: string, fin: string, quedan: number) => ({
    period_id: period, enrollment_id: `e-${period}`, estudiante: nombre, curso: 'Ajedrez', dias: [5, 1, 3], hora_inicio: '16:00', hora_fin: '17:00', fin, clases_que_quedan: quedan,
  });
  club.profes = [{ profesor_id: 'p-1', profesor: 'Carlos Mamani', celular: '70000050', branch_id: 'suc-quilla', sucursal: 'Quillacollo',
    estudiantes: [est('per-1', 'Ana Pérez', '2027-01-08', 2), est('per-2', 'Beto Gil', '2027-01-11', 3)] }];

  // La sección 61 del SQL los enciende; apagados no consultan ni mandan.
  assert.equal((await uno(`select avisar_faltas and avisar_profesores as si from siguelo_club_avisos where empresa_id = $1`, [empresa])).si, true, 'la sección 61 los enciende');
  await pg.query(`update siguelo_club_avisos set avisar_faltas = false, avisar_profesores = false where empresa_id = $1`, [empresa]);
  const antes = club.consultas.length;
  avanzar(24 * 60 * MIN);
  hasta('09:00');
  await vuelta();
  assert.equal(a('59170000040').length + a('59170000050').length, 0, 'apagados no mandan');
  assert.equal(club.consultas.length, antes, 'ni consultan al club');

  await pg.query(`update siguelo_club_avisos set avisar_faltas = true, avisar_profesores = true where empresa_id = $1`, [empresa]);
  hasta('07:59');
  await vuelta();
  assert.equal(a('59170000040').length, 0, 'antes de las 8:00 no sale');
  hasta('08:00');
  await vuelta();
  const aRosa = a('59170000040');
  assert.equal(aRosa.length, 1, 'a las 8:00 le llega al papá o mamá');
  assert.equal(aRosa[0].texto, mensajeFaltas(club.faltas[0]));
  assert.match(aRosa[0].texto, /^¡Hola Rosa! 👋 Le saludamos de Club Infinity Chess \(Quillacollo\)\./);
  assert.match(aRosa[0].texto, /Leo faltó a sus últimas \*3 clases\* de Ajedrez \(lunes 4\/1, miércoles 6\/1 y viernes 8\/1\)/);
  assert.equal(aRosa[0].linea, L1, 'sale del número de su sucursal');
  const aProfe = a('59170000050');
  assert.equal(aProfe.length, 1, 'al profesor le llega un solo mensaje con sus estudiantes');
  assert.match(aProfe[0].texto, /^¡Hola profe Carlos! 👋/);
  assert.match(aProfe[0].texto, /Estos estudiantes están por terminar su mensualidad:\n• Ana Pérez — Ajedrez \(Lu\/Mi\/Vi 16:00\): termina el viernes 8\/1, le quedan 2 clases\n• Beto Gil — Ajedrez \(Lu\/Mi\/Vi 16:00\): termina el lunes 11\/1, le quedan 3 clases/);
  assert.match(aProfe[0].texto, /revise el avance de cada uno/);

  // Otra vuelta (y al día siguiente): la misma racha y las mismas mensualidades no se repiten.
  avanzar(20 * MIN);
  await vuelta();
  avanzar(24 * 60 * MIN);
  hasta('09:00');
  club.faltas = [falta('e-40', '2027-01-04', ['2027-01-04', '2027-01-06', '2027-01-08', '2027-01-11'])];
  club.profes[0].estudiantes.push(est('per-3', 'Ciro Paz', '2027-01-13', 3));
  await vuelta();
  assert.equal(a('59170000040').length, 1, 'una sola vez por racha (aunque falte una 4.ª)');
  const aProfe2 = a('59170000050');
  assert.equal(aProfe2.length, 2, 'al profesor solo le llega lo nuevo');
  assert.match(aProfe2[1].texto, /Este estudiante está por terminar su mensualidad:\n• Ciro Paz — Ajedrez/);
  assert.doesNotMatch(aProfe2[1].texto, /Ana Pérez|Beto Gil/);
  assert.equal(mensajeProfesor({ ...club.profes[0], estudiantes: [est('x', 'Uno Solo', '2027-01-13', 1)] }).includes('le queda 1 clase'), true);
  // Volvió a clases y luego faltó 3 otra vez: nueva racha, nuevo aviso.
  club.faltas = [falta('e-40', '2027-01-20', ['2027-01-20', '2027-01-22', '2027-01-25'])];
  avanzar(20 * MIN);
  await vuelta();
  assert.equal(a('59170000040').length, 2, 'una racha nueva se avisa otra vez');
  // Después de las 20:00 no sale (queda para el día siguiente).
  club.faltas = [falta('e-41', '2027-01-20', ['2027-01-20', '2027-01-22', '2027-01-25'], '70000041')];
  hasta('20:00');
  await vuelta();
  assert.equal(a('59170000041').length, 0, 'de noche no sale');
  hasta('08:00');
  await vuelta();
  assert.equal(a('59170000041').length, 1, 'sale a la mañana siguiente');
  const notas = (await pg.query(`select texto from siguelo_registro where texto like 'Aviso%' order by texto`)).rows.map((r: any) => r.texto);
  assert.ok(notas.some((t: string) => t.startsWith('Aviso de 3 faltas seguidas de Leo en Ajedrez')), JSON.stringify(notas));
  assert.ok(notas.some((t: string) => t.startsWith('Aviso al profesor: 2 estudiantes están por terminar su mensualidad (Ana, Beto)')), JSON.stringify(notas));
  paso('3 faltas seguidas: al papá o mamá, de 8:00 a 20:00, una vez por racha; fin de mensualidad: al profesor, un mensaje con sus estudiantes, una vez por mensualidad; la sección 61 los enciende y se pueden apagar');
}

console.log(`\n${ok} pasos OK · inicios de sesión del vendedor: ${club.logins} · mensajes "enviados":`);
for (const e of enviados) console.log('  →', e.jid.split('@')[0], JSON.stringify(e.texto ?? e.documento).slice(0, 140));
