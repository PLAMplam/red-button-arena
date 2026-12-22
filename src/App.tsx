import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { BarChart3, Flame, LogIn, LogOut, Users } from 'lucide-react';
import { DEFAULT_CFG, type ArenaConfig, type MyBotConfig } from '../shared/engine.js';
import { MonteCarloLab, type SavedSimRun } from './components/MonteCarloLab';
import { OnlineArena } from './components/OnlineArena';
import { SoloArena, type SavedBotPreset } from './components/SoloArena';
import {
  OperationType,
  auth,
  db,
  handleFirestoreError,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase';

type TabId = 'solo' | 'online' | 'lab';

export function App() {
  const [tab, setTab] = useState<TabId>('solo');
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [needsStandaloneBrowser, setNeedsStandaloneBrowser] = useState(false);

  const [activeConfig, setActiveConfig] = useState<ArenaConfig>({ ...DEFAULT_CFG });
  const [externalBotCfg, setExternalBotCfg] = useState<MyBotConfig | null>(null);
  const [savedPresets, setSavedPresets] = useState<SavedBotPreset[]>([]);
  const [savedRuns, setSavedRuns] = useState<SavedSimRun[]>([]);

  // Scoped auth listener: attach user-owned Firestore queries ONLY after user resolves
  useEffect(() => {
    let unsubPresets: (() => void) | null = null;
    let unsubRuns: (() => void) | null = null;

    const unsubAuth = onAuthStateChanged(auth, (u) => {
      unsubPresets?.();
      unsubRuns?.();
      unsubPresets = null;
      unsubRuns = null;
      setUser(u);

      if (!u) {
        setSavedPresets([]);
        setSavedRuns([]);
        return;
      }

      unsubPresets = onSnapshot(
        query(collection(db, 'botPresets'), where('ownerId', '==', u.uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data() as Omit<SavedBotPreset, 'id'>),
            id: d.id,
          }));
          list.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setSavedPresets(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'botPresets')
      );

      unsubRuns = onSnapshot(
        query(collection(db, 'simRuns'), where('ownerId', '==', u.uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data() as Omit<SavedSimRun, 'id'>),
            id: d.id,
          }));
          list.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setSavedRuns(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'simRuns')
      );
    });

    return () => {
      unsubPresets?.();
      unsubRuns?.();
      unsubAuth();
    };
  }, []);

  const handleSignIn = useCallback(async () => {
    setAuthError(null);
    const res = await signInWithGoogle();
    if (!res.ok) {
      if (res.needsStandaloneBrowser) setNeedsStandaloneBrowser(true);
      if (res.error) setAuthError(res.error);
      return false;
    }
    setNeedsStandaloneBrowser(false);
    return true;
  }, []);

  return (
    <div className="mx-auto max-w-2xl px-3 py-4">
      {/* Header */}
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-extrabold tracking-wide text-white">RED BUTTON ARENA v4.1</h1>
          <p className="text-xs text-slate-400">
            เกมกลยุทธ์ปุ่มแดง • Batch Tick • Provably Fair • Anti-Death Spiral
          </p>
        </div>

        <div className="flex items-center gap-2">
          {user ? (
            <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900 py-1 pl-2.5 pr-1.5 text-xs">
              <span className="max-w-[120px] truncate font-medium text-emerald-300">
                {user.displayName || user.email}
              </span>
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
              >
                <LogOut className="h-3 w-3" />
                ออก
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleSignIn()}
              className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/50 bg-blue-600/20 px-3 py-1.5 text-xs font-bold text-blue-200 hover:bg-blue-600/30"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign in with Google
            </button>
          )}
        </div>
      </header>

      {/* Navigation Tabs */}
      <nav className="mb-4 grid grid-cols-3 gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 p-1">
        <button
          type="button"
          onClick={() => setTab('solo')}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
            tab === 'solo'
              ? 'bg-red-600 text-white shadow'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <Flame className="h-3.5 w-3.5" />
          เล่นเดี่ยว v4
        </button>
        <button
          type="button"
          onClick={() => setTab('online')}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
            tab === 'online'
              ? 'bg-emerald-600 text-white shadow'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          ออนไลน์
        </button>
        <button
          type="button"
          onClick={() => setTab('lab')}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
            tab === 'lab'
              ? 'bg-blue-600 text-white shadow'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5" />
          Sim & Sandbox
        </button>
      </nav>

      {/* Active View */}
      <main>
        {tab === 'solo' && (
          <SoloArena
            activeConfig={activeConfig}
            user={user}
            savedPresets={savedPresets}
            externalMyBotCfg={externalBotCfg}
            onRequestSignIn={handleSignIn}
          />
        )}
        {tab === 'online' && (
          <OnlineArena
            user={user}
            authError={authError}
            needsStandaloneBrowser={needsStandaloneBrowser}
            onSignIn={handleSignIn}
          />
        )}
        {tab === 'lab' && (
          <MonteCarloLab
            activeConfig={activeConfig}
            user={user}
            savedRuns={savedRuns}
            onApplyConfig={(cfg) => {
              setActiveConfig(cfg);
              setTab('solo');
            }}
            onApplyBestBot={(cfg) => {
              setExternalBotCfg(cfg);
              setTab('solo');
            }}
            onRequestSignIn={handleSignIn}
          />
        )}
      </main>
    </div>
  );
}

export default App;
