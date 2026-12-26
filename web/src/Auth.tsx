import { useState } from 'react';
import { api } from './api';
import { ProfileForm } from './ProfileForm';

export function Auth({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const credentials = (
    <>
      <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      <label>Password<input type="password" value={password} minLength={8} onChange={(e) => setPassword(e.target.value)} required /></label>
    </>
  );

  return (
    <div className="auth">
      <h1>🧞 Twiggy Genie</h1>
      <p className="muted">Say what you want to eat. Genie orders it, safely.</p>
      {mode === 'login' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            api('/auth/login', 'POST', { email, password }).then(onDone, (x) => setError(x.message));
          }}
        >
          {credentials}
          <button className="primary">Log in</button>
        </form>
      ) : (
        <ProfileForm
          submit="Create account"
          before={credentials}
          onSubmit={async (profile) => {
            await api('/auth/signup', 'POST', { email, password, profile });
            onDone();
          }}
        />
      )}
      {error && <p className="error">{error}</p>}
      <button className="link" onClick={() => { setError(''); setMode(mode === 'login' ? 'signup' : 'login'); }}>
        {mode === 'login' ? 'New here? Sign up' : 'Have an account? Log in'}
      </button>
    </div>
  );
}
