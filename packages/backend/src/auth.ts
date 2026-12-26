/**
 * Identity with Better Auth: email + password, Google and Microsoft sign-in, magic links,
 * email confirmation, password reset, two-step login (TOTP) and rate limiting.
 * Workspaces, roles, invites and API tokens stay in our own tables (accounts.ts).
 */
import { betterAuth } from 'better-auth';
import { magicLink, twoFactor } from 'better-auth/plugins';
import { getMigrations } from 'better-auth/db/migration';
import { pool } from './db.js';
import { config } from './config.js';
import { sendMail, actionEmail, mailConfigured } from './mail.js';
import { createWorkspace } from './accounts.js';

const env = process.env;
export const webUrl = () => env.WEB_URL || 'http://localhost:5173';
export const authProviders = () => ({
  google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  microsoft: !!(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET),
  email: mailConfigured(),
});

export const auth = betterAuth({
  appName: 'EstraFlow',
  // The browser reaches the API through the web app's origin (Vite proxy in development).
  baseURL: env.BETTER_AUTH_URL || webUrl(),
  secret: env.BETTER_AUTH_SECRET || config.secretKey,
  trustedOrigins: [webUrl(), config.publicUrl],
  database: pool,
  emailAndPassword: {
    enabled: true,
    // Only require confirmation when we can actually send the email.
    requireEmailVerification: mailConfigured(),
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      const m = actionEmail('Reset your EstraFlow password', 'Someone asked to reset the password for this account.', 'Choose a new password', url);
      void sendMail({ to: user.email, subject: 'Reset your EstraFlow password', ...m });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      const m = actionEmail('Confirm your email', `Welcome to EstraFlow, ${user.name || 'there'}. Confirm this address to finish setting up your account.`, 'Confirm email', url);
      void sendMail({ to: user.email, subject: 'Confirm your EstraFlow email', ...m });
    },
  },
  socialProviders: {
    ...(authProviders().google ? { google: { clientId: env.GOOGLE_CLIENT_ID!, clientSecret: env.GOOGLE_CLIENT_SECRET!, prompt: 'select_account' as const } } : {}),
    ...(authProviders().microsoft ? { microsoft: { clientId: env.MICROSOFT_CLIENT_ID!, clientSecret: env.MICROSOFT_CLIENT_SECRET!, tenantId: env.MICROSOFT_TENANT_ID || 'common', prompt: 'select_account' as const } } : {}),
  },
  plugins: [
    magicLink({
      expiresIn: 600,
      storeToken: 'hashed',
      sendMagicLink: async ({ email, url }) => {
        const m = actionEmail('Your EstraFlow sign-in link', 'Use this link to sign in. It works once and expires in 10 minutes.', 'Sign in to EstraFlow', url);
        void sendMail({ to: email, subject: 'Your EstraFlow sign-in link', ...m });
      },
    }),
    twoFactor(),
  ],
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  rateLimit: {
    enabled: true, storage: 'database', window: 60, max: 120,
    customRules: {
      '/sign-in/email': { window: 60, max: 5 },
      '/sign-up/email': { window: 60, max: 5 },
      '/request-password-reset': { window: 300, max: 3 },
      '/sign-in/magic-link': { window: 300, max: 3 },
    },
  },
  databaseHooks: {
    user: {
      // Every new account gets its own workspace, where it is the owner.
      create: { after: async user => { await createWorkspace(`${(user.name || user.email.split('@')[0]).split(' ')[0]}'s workspace`, user.id); } },
    },
  },
});

/** Create or update Better Auth's tables (user, session, account, verification, twoFactor, rateLimit). */
export async function migrateAuth(): Promise<void> {
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
}
