import type { WAMessage } from '@whiskeysockets/baileys';
import { anuncioDelMensaje, revisarAnuncio } from '../siguelo/anuncios.js';

// Cuando alguien escribe desde un anuncio "Click to WhatsApp" de Meta, el mensaje trae el dato del
// anuncio (Facebook o Instagram). Si no lo trae, sirve una de tus frases del anuncio (Reportes →
// Anuncios), que también sirve para TikTok. La lógica está en siguelo/anuncios.ts.
export function detectarOrigenAnuncio(msg: WAMessage): string | null {
  return anuncioDelMensaje(msg)?.red ?? null;
}

// Anota el chat como "llegó por un anuncio" (con su número) y le pone el origen al contacto si todavía
// no tiene uno: lo que el equipo escribió a mano en la ficha nunca se pisa.
export async function guardarOrigenDeAnuncio(lineaId: string, telefono: string, conversacionId: string, msg: WAMessage, texto: string | null): Promise<void> {
  if (msg.key.fromMe) return;
  await revisarAnuncio({ lineaId, conversacionId, telefono, texto, msg });
}
