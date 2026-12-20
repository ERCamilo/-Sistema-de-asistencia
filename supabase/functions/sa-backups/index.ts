import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleBackup } from "./handler.mjs";

const storage = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } }).storage.from("sa-private-backups");

Deno.serve((req) => handleBackup(req, storage));
