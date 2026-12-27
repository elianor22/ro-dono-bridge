import { createClient } from '@supabase/supabase-js';

const res = await fetch('/api/config');
if (!res.ok) {
  throw new Error(`Could not load the configuration (HTTP ${res.status})`);
}
const { supabaseUrl, supabasePublishableKey } = await res.json();

export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    // Session ends when the tab closes, as the admin key did.
    storage: window.sessionStorage,
    detectSessionInUrl: false,
  },
});
