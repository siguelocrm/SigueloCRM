// WhatsApp falso: guarda lo que se "envía" en vez de mandarlo.
export const enviados = [];
export const linea = { activa: true };
let n = 0;

const sock = (lineaId) => ({
  // ID interno de WhatsApp (LID) → número real que WhatsApp conoce (linea.lidPn = { '2786…': '5917…' }).
  signalRepository: { lidMapping: { async getPNForLID(lid) { const pn = (linea.lidPn || {})[String(lid).split('@')[0]]; return pn ? `${pn}@s.whatsapp.net` : null; } } },
  // Este número (linea.user, solo si la prueba lo pone) y sus grupos (linea.grupos = { 'id@g.us': [participantes] }).
  get user() { return linea.user; },
  async groupMetadata(jid) { return { participants: (linea.grupos || {})[jid] || [] }; },
  async onWhatsApp(jid) {
    return (linea.sinWhatsapp || []).includes(String(jid).split('@')[0]) ? [] : [{ jid, exists: true }];
  },
  async sendMessage(jid, contenido) {
    // falla: un error real (número bloqueado...). caidas: cuántas veces más se "cae la conexión" (se recupera sola).
    if (linea.falla) throw new Error(typeof linea.falla === 'string' ? linea.falla : 'Error de envío (falso)');
    // cuelga: WhatsApp no responde nunca (la promesa no termina).
    if (linea.cuelga) return new Promise(() => {});
    if (linea.caidas > 0) {
      linea.caidas--;
      throw new Error('Connection Closed');
    }
    enviados.push({ jid, linea: lineaId, texto: contenido.text ?? contenido.caption, imagen: contenido.image?.url, documento: contenido.document?.url, ubicacion: contenido.location, en: Date.now() });
    return { key: { id: `WID-${++n}` } };
  },
});

export function obtenerSesion(lineaId) {
  // linea.apagadas = [ids]: solo esos números están desconectados.
  return linea.activa && !(linea.apagadas || []).includes(lineaId) ? { sock: sock(lineaId), estado: 'activo', qrDataUrl: null } : undefined;
}

// Dónde estaría la sesión guardada (para "¿está vinculado?"): una carpeta temporal por número.
import os from 'node:os';
import path from 'node:path';
export function carpetaAuth(lineaId) {
  return path.join(os.tmpdir(), 'siguelo-pruebas-auth', lineaId);
}
