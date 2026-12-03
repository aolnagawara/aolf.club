// Baileys is the only deployed WhatsApp transport. Meta lives in integrations/whatsapp-meta.
export { default } from '../_lib/whatsapp/bridgeHandler.js';

export const config = { api: { bodyParser: false }, maxDuration: 120 };
