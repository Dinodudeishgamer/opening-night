// Who is using the app.
//
// Supabase Auth holds this phone's session (an anonymous user, created when
// an invite code was entered here); the database says whether that Auth user
// is linked to a member (whoami). The app needs both, so there are four
// states, not two:
//
//   loading     restoring the saved session
//   signedOut   no Auth session
//   noMember    a session, but no member behind it: access was reset,
//               paused, removed, or moved to another phone
//   member      linked to an active member; `me` says who, and whether they
//               are the organizer
//
// Signing in with an invite ends by linking the two (complete_invite_claim).
// That happens here, once, whenever a fresh session turns out to have an
// invite waiting, so the screens never have to think about it.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { completeInviteClaim, listMembers, whoami } from '@/lib/api';
import { registerThisDevice, unregisterThisDevice } from '@/lib/push';
import { forgetSaved, readCopy, saveCopy } from '@/lib/offline-cache';
import { forgetSettings } from '@/lib/settings-cache';
import { supabase } from '@/lib/supabase';
import type { Me, Member } from '@/lib/types';

type Status = 'loading' | 'signedOut' | 'noMember' | 'member';

/** Who a login is, saved on the phone for opening the app with no signal. */
interface SavedWho {
  userId: string;
  me: Me;
  members: Member[];
}

interface SessionValue {
  status: Status;
  me: Me | null;
  isOwner: boolean;
  /** Every member, past and present, for putting names and faces to ids. */
  members: Member[];
  memberById: (id: string | null | undefined) => Member | undefined;
  /** Re-reads who the caller is and the member list. */
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  // True while the app runs on the saved copy of who this is (no signal at launch).
  const [offline, setOffline] = useState(false);
  // Guards against an older resolve finishing after a newer one.
  const generation = useRef(0);

  const resolve = useCallback(async (session: Session | null) => {
    const mine = ++generation.current;
    if (!session) {
      setMe(null);
      setMembers([]);
      setStatus('signedOut');
      setOffline(false);
      // Signed out however it happened: nothing saved for the last login stays.
      void forgetSaved(AsyncStorage);
      void forgetSettings(AsyncStorage);
      return;
    }
    try {
      let who = await whoami();
      if (who.outcome === 'no_member' && who.pending_invite) {
        await completeInviteClaim();
        who = await whoami();
      }
      if (mine !== generation.current) return;
      if (who.outcome !== 'ok') {
        setMe(null);
        setStatus('noMember');
        return;
      }
      const meNow: Me = { member_id: who.member_id, first_name: who.first_name, last_initial: who.last_initial, role: who.role };
      setMe(meNow);
      setStatus('member');
      const list = await listMembers();
      setMembers(list);
      setOffline(false);
      // Who this login is, kept for opening the app with no signal.
      void saveCopy<SavedWho>(AsyncStorage, 'who', { userId: session.user.id, me: meNow, members: list });
      void registerThisDevice();
    } catch {
      // Offline at launch, or the server is unreachable. A signed-in member
      // is never thrown out for that: the last copy of who they are (saved on
      // this phone, for this login) lets the app open on its saved copies,
      // and it tries again shortly.
      if (mine !== generation.current) return;
      const saved = await readCopy<SavedWho>(AsyncStorage, 'who');
      if (mine !== generation.current) return;
      if (saved && saved.value.userId === session.user.id) {
        setMe((current) => current ?? saved.value.me);
        setMembers((current) => (current.length > 0 ? current : saved.value.members));
        setStatus('member');
        setOffline(true);
      } else {
        setStatus((current) => (current === 'loading' ? 'noMember' : current));
      }
    }
  }, []);

  // While running on the saved copy, try again every 20 seconds and whenever
  // the app comes back to the front, until the server answers.
  useEffect(() => {
    if (!offline) return;
    const retry = () => void supabase.auth.getSession().then(({ data }) => resolve(data.session));
    const timer = setInterval(retry, 20_000);
    const listener = AppState.addEventListener('change', (next) => {
      if (next === 'active') retry();
    });
    return () => {
      clearInterval(timer);
      listener.remove();
    };
  }, [offline, resolve]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => resolve(data.session));
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      // Token refreshes do not change who anyone is.
      if (event === 'TOKEN_REFRESHED') return;
      // Deferred: Supabase holds a lock while this callback runs, and resolve() calls back into it.
      setTimeout(() => void resolve(session), 0);
    });
    return () => data.subscription.unsubscribe();
  }, [resolve]);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    await resolve(data.session);
  }, [resolve]);

  const signOut = useCallback(async () => {
    await unregisterThisDevice();
    await forgetSettings(AsyncStorage);
    await forgetSaved(AsyncStorage);
    await supabase.auth.signOut();
  }, []);

  const value = useMemo<SessionValue>(() => {
    const byId = new Map(members.map((member) => [member.id, member]));
    return {
      status,
      me,
      isOwner: me?.role === 'owner',
      members,
      memberById: (id) => (id ? byId.get(id) : undefined),
      refresh,
      signOut,
    };
  }, [status, me, members, refresh, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
