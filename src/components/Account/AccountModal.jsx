import { useState } from 'react';
import { X, UserRound, LogOut } from 'lucide-react';
import { login, signup, logout } from '../../services/api';

export default function AccountModal({ user, onClose, onAuthenticated, onSignOut }) {
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async event => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const account = mode === 'signup' ? await signup(username, password) : await login(username, password);
      onAuthenticated(account); onClose();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const signOut = () => { logout(); onSignOut(); onClose(); };
  return <div className="account-backdrop" onClick={onClose}>
    <section className="account-modal" onClick={event => event.stopPropagation()}>
      <button className="account-close" onClick={onClose} aria-label="Close"><X size={19}/></button>
      <div className="account-icon"><UserRound size={22}/></div>
      <span className="eyebrow">YOUR SLUURM ACCOUNT</span>
      {user ? <>
        <h2>Hey, {user.username}.</h2><p>Your account is connected to the Sluurm backend.</p>
        <button className="account-submit" onClick={signOut}><LogOut size={16}/> Sign out</button>
      </> : <>
        <h2>{mode === 'login' ? 'Welcome back.' : 'Make an account.'}</h2>
        <p>{mode === 'login' ? 'Sign in to your Sluurm account.' : 'Create an account with a username and password.'}</p>
        <form onSubmit={submit} className="account-form">
          <label>Username<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} minLength={3} maxLength={32} required placeholder="Your username"/></label>
          <label>Password<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e=>setPassword(e.target.value)} minLength={mode === 'signup' ? 10 : 1} maxLength={200} required placeholder={mode === 'signup' ? 'At least 10 characters' : 'Your password'}/></label>
          {error&&<div className="account-error">{error}</div>}
          <button className="account-submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        </form>
        <button className="account-switch" onClick={()=>{setMode(mode==='login'?'signup':'login');setError('')}}>{mode==='login'?'Need an account? Sign up':'Already have an account? Sign in'}</button>
      </>}
    </section>
  </div>;
}
