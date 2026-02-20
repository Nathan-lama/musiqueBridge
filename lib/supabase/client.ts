import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types";

/**
 * Browser-side Supabase client (anon key, respects RLS).
 * Use in Client Components and browser-only code.
 */
export function createBrowserClient() {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    process.env.SUPABASE_URL!;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_ANON_KEY!;

  return createClient<Database>(url, anonKey);
}
