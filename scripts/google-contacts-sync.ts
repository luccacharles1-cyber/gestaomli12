// Roda uma rodada da sincronização com o Google Contatos fora da Netlify (teste local ou emergência).
// Uso: bun scripts/google-contacts-sync.ts [store_id]   — lê SUPABASE_* e GOOGLE_* do .env
import { createClient } from "@supabase/supabase-js";
import { runGoogleContactsSyncWithAdmin } from "../src/lib/google-contacts.server";

const url = process.env["SUPABASE_URL"];
const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
if (!url || !key) throw new Error("Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no .env.");
const admin = createClient(url, key, { auth: { persistSession: false } });
const result = await runGoogleContactsSyncWithAdmin(admin, process.env, process.argv[2]);
console.log(JSON.stringify(result));
