export interface Env {
  DB: D1Database;
  TURNSTILE_SECRET_KEY: string;
  TURNSTILE_SITE_KEY: string;
  TURNSTILE_HOSTNAMES: string;
  IP_HASH_SECRET: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  ADMIN_EMAILS: string;
  SIGNUP_EMAIL?: SendEmail;
  NOTIFY_EMAIL_TO?: string;
  NOTIFY_EMAIL_FROM?: string;
  NOTIFY_ADMIN_URL?: string;
}
export interface ProjectRow {
  slug: string; name: string; description: string; allowed_origins: string;
  metadata: string; status: 'active' | 'archived'; signup_count: number;
  created_at: string; updated_at: string;
}
export interface SubscriberRow {
  id: string; project: string; email: string; name: string | null;
  metadata: string; source: string | null; origin: string; created_at: string;
}
