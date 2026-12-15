import { Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { UserAccount } from '../types/ospf';

interface AuthGateProps {
  needsBootstrap: boolean;
  onAuthenticated: (token: string, user: UserAccount) => void;
}

export function AuthGate({ needsBootstrap, onAuthenticated }: AuthGateProps) {
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retrySeconds, setRetrySeconds] = useState<number>(0);
  const [submitting, setSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (retrySeconds <= 0) return;
    const timer = window.setInterval(() => {
      setRetrySeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retrySeconds]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (needsBootstrap && password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = needsBootstrap ? '/api/auth/bootstrap' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await res.json();
      if (res.status === 429) {
        const headerWait = Number.parseInt(res.headers.get('Retry-After') || '0', 10);
        const waitSec = Number(data.retry_after_seconds || headerWait || 60);
        setRetrySeconds(waitSec);
        setErrorMsg(data.detail || `Too many login attempts. Wait ${waitSec}s.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.detail || 'Authentication failed');
        return;
      }
      setRetrySeconds(0);
      onAuthenticated(data.access_token as string, data.user as UserAccount);
    } catch {
      setErrorMsg('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-8">
        <div className="flex items-center gap-2.5 text-slate-900">
          {needsBootstrap ? (
            <ShieldCheck className="h-5 w-5 text-blue-700" />
          ) : (
            <Lock className="h-5 w-5 text-slate-800" />
          )}
          <h1 className="text-lg font-bold tracking-tight">OSPF Link Cost Control</h1>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-slate-600">
          {needsBootstrap
            ? 'First-run setup: Create the initial Administrator account to manage routers, OSPF costs, and operator roles.'
            : 'Sign in with your network operations credentials to inspect OSPF metrics and manage link costs.'}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="auth-username" className="block text-xs font-medium text-slate-700">
              Username
            </label>
            <input
              id="auth-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={needsBootstrap ? 'e.g. netops-admin' : 'Enter username'}
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={8}
              autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>

          {needsBootstrap && (
            <div>
              <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-700">
                Confirm Admin Password
              </label>
              <input
                id="auth-confirm"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
              />
            </div>
          )}

          {retrySeconds > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <p className="font-semibold">Login temporarily rate-limited (HTTP 429)</p>
                <p className="mt-0.5 font-mono tabular-nums">
                  Retry allowed in {retrySeconds}s
                </p>
              </div>
            </div>
          )}

          {errorMsg && retrySeconds === 0 && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || retrySeconds > 0}
            className="w-full rounded-md bg-slate-900 px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting
              ? 'Authenticating...'
              : retrySeconds > 0
              ? `Locked (${retrySeconds}s)`
              : needsBootstrap
              ? 'Create Admin Account & Sign In'
              : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
