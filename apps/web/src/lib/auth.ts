/** Better Auth client. The API mounts Better Auth at /api/auth/*, reached through the web app's own origin. */
import { createAuthClient } from 'better-auth/react';
import { magicLinkClient, twoFactorClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  baseURL: typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173',
  basePath: '/api/auth',
  plugins: [
    magicLinkClient(),
    // The login screen checks `twoFactorRedirect` in the sign-in response itself and shows the code step.
    twoFactorClient(),
  ],
});

interface BAError { message?: string; code?: string; status?: number; statusText?: string }

/** Plain-English message for a Better Auth error. */
export function authErrorText(err: BAError | null | undefined): string {
  if (!err) return 'Something went wrong. Please try again.';
  const code = err.code ?? '';
  const map: Record<string, string> = {
    INVALID_EMAIL_OR_PASSWORD: 'That email and password don’t match. Check them and try again.',
    USER_ALREADY_EXISTS: 'An account with this email already exists. Log in instead.',
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'An account with this email already exists. Log in instead.',
    EMAIL_NOT_VERIFIED: 'Please confirm your email first. We sent you a link.',
    PASSWORD_TOO_SHORT: 'Use at least 8 characters for your password.',
    PASSWORD_TOO_LONG: 'That password is too long.',
    INVALID_PASSWORD: 'That password is not right.',
    INVALID_TOKEN: 'This link has expired or was already used. Ask for a new one.',
    INVALID_CODE: 'That code is not right. Try the newest code from your app.',
    INVALID_BACKUP_CODE: 'That backup code is not right, or it was already used.',
    TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Too many tries. Log in again to get a new chance.',
    INVALID_TWO_FACTOR_COOKIE: 'Your sign-in took too long. Log in again.',
    CREDENTIAL_ACCOUNT_NOT_FOUND: 'This account has no password yet. Sign in with a link or with Google or Microsoft.',
  };
  if (map[code]) return map[code];
  if (err.status === 429) return 'Too many tries. Wait a minute, then try again.';
  return err.message || err.statusText || 'Something went wrong. Please try again.';
}
