import React, { createContext, useState, useContext, useEffect } from 'react';
import { supabase, refreshReaderMode, refreshTestPricing, USER_AUTH_MODE } from '../services/supabaseClient';
import { toast } from '../components/Toast';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const AUTH_STORAGE_KEY = 'authSession';
const USER_STORAGE_KEY = 'user';
const SKIP_STORAGE_KEY = 'skippedSignIn';
const SESSION_EXPIRY_BUFFER = 5 * 60 * 1000; // 5 minutes buffer before session expiry

const AuthContext = createContext();

// Supabase gives expires_at in SECONDS since 1970; Date wants milliseconds (reading it as ms made
// every saved session look expired since 1970 and forced needless token refreshes).
const expiryMs = (v) => { const x = Number(v) || 0; return x < 1e12 ? x * 1000 : x; };

/** Wallet address of an account that signed in with a wallet (Seeker / Phantom), if any. */
function web3AddressOf(authUser) {
  const ids = authUser?.identities || [];
  for (const i of ids) {
    const d = i?.identity_data || {};
    const a = d.address || d.custom_claims?.address || (typeof d.sub === 'string' ? d.sub.split(':').pop() : null);
    if (i?.provider === 'web3' && a) return a;
  }
  return authUser?.user_metadata?.custom_claims?.address || null;
}

/** Display name: Google name → email name → shortened wallet "7xKX…9fQ2" (never the full address). */
function displayNameOf(authUser) {
  const full = authUser?.user_metadata?.full_name || authUser?.user_metadata?.name;
  if (full) return full;
  if (authUser?.email) return authUser.email.split('@')[0];
  const a = web3AddressOf(authUser);
  return a ? `${a.slice(0, 4)}…${a.slice(-4)}` : 'Reader';
}

const secureStore = {
  setItemAsync: async (key, value) => {
    try {
      if (Platform.OS === 'web') {
        localStorage.setItem(key, value);
      } else {
        await SecureStore.setItemAsync(key, value);
      }
    } catch (error) {
      console.error(`Error storing ${key}:`, error);
      // Fall back to AsyncStorage
      await AsyncStorage.setItem(key, value);
    }
  },
  getItemAsync: async (key) => {
    try {
      if (Platform.OS === 'web') {
        return localStorage.getItem(key);
      } else {
        const value = await SecureStore.getItemAsync(key);
        return value;
      }
    } catch (error) {
      console.error(`Error retrieving ${key}:`, error);
      // Fall back to AsyncStorage
      return await AsyncStorage.getItem(key);
    }
  },
  deleteItemAsync: async (key) => {
    try {
      if (Platform.OS === 'web') {
        localStorage.removeItem(key);
      } else {
        await SecureStore.deleteItemAsync(key);
      }
    } catch (error) {
      console.error(`Error deleting ${key}:`, error);
      // Fall back to AsyncStorage
      await AsyncStorage.removeItem(key);
    }
  }
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [skippedSignIn, setSkippedSignIn] = useState(false);

  // Phase 3 live test: switch this account into "reader mode" if the
  // database says so (settings.reader_mode). Off for everyone by default.
  useEffect(() => {
    let cancelled = false;
    refreshTestPricing(user).then((on) => {
      if (!cancelled && on) console.log('[AuthContext] Test pricing ($0.0025 chapters) for this account');
    });
    refreshReaderMode(user).then((on) => {
      if (!cancelled && on && !USER_AUTH_MODE) {
        console.log('[AuthContext] Reader mode ON for this account (Phase 3 test)');
        toast.info('🔒 Security test mode is on for your account', { duration: 4000 });
      }
    });
    return () => { cancelled = true; };
  }, [user?.id]);

  // Store session securely
  const persistSession = async (session) => {
    if (!session) return;
    
    try {
      const sessionString = JSON.stringify(session);
      await secureStore.setItemAsync(AUTH_STORAGE_KEY, sessionString);
      console.log('[persistSession] Session stored securely');
    } catch (err) {
      console.error('[persistSession] Error storing session:', err.message);
    }
  };

  // Retrieve stored session
  const getPersistedSession = async () => {
    try {
      const sessionString = await secureStore.getItemAsync(AUTH_STORAGE_KEY);
      if (!sessionString) return null;
      
      const session = JSON.parse(sessionString);
      
      // Check if session is expired or about to expire
      if (session.expires_at) {
        const expiresAt = expiryMs(session.expires_at);
        const now = Date.now();
        
        // If expired or about to expire within buffer time, return null
        if (expiresAt - now < SESSION_EXPIRY_BUFFER) {
          console.log('[getPersistedSession] Session expired or about to expire');
          await secureStore.deleteItemAsync(AUTH_STORAGE_KEY);
          return null;
        }
      }
      
      return session;
    } catch (err) {
      console.error('[getPersistedSession] Error retrieving session:', err.message);
      return null;
    }
  };

  const syncUserWithDatabase = async (userData) => {
    if (!userData || userData.isGuest) return null;
    try {
      console.log('[syncUserWithDatabase] Syncing user:', userData.id);
      const { data: existingUser, error: userError } = await supabase
        .from('users')
        .select('id, name')
        .eq('id', userData.id)
        .single();

      if (userError && userError.code !== 'PGRST116') {
        throw userError;
      }

      if (!existingUser) {
        console.log('[syncUserWithDatabase] Creating new user entry');
        const { error: insertError } = await supabase
          .from('users')
          .insert({
            id: userData.id,
            email: userData.email || null,
            name: displayNameOf(userData),
            has_updated_profile: false,
          });
        if (insertError) throw insertError;
      }

      const syncedUser = {
        id: userData.id,
        email: userData.email || null,
        // Google accounts keep their Google name as before; wallet accounts use the name they set in the app.
        name: (userData.email || userData.user_metadata?.full_name) ? displayNameOf(userData) : (existingUser?.name || displayNameOf(userData)),
        walletSignIn: web3AddressOf(userData) || undefined,
        isGuest: false,
      };
      console.log('[syncUserWithDatabase] Synced user:', syncedUser);
      return syncedUser;
    } catch (err) {
      console.error('[syncUserWithDatabase] Error:', err.message);
      throw err;
    }
  };

  // Refresh session if needed
  const refreshSessionIfNeeded = async (currentSession) => {
    if (!currentSession) return null;
    
    try {
      // Check if session is close to expiry
      const expiresAt = expiryMs(currentSession.expires_at);
      const now = Date.now();
      
      // If session is valid for more than buffer time, return it
      if (expiresAt - now > SESSION_EXPIRY_BUFFER) {
        return currentSession;
      }
      
      console.log('[refreshSessionIfNeeded] Refreshing session');
      // getSession refreshes when needed, under Supabase's own lock (several tabs or a parallel
      // auto-refresh can't spend the same one-time refresh token twice — that revoked sessions).
      const { data, error } = await supabase.auth.getSession();
      
      if (error) {
        console.error('[refreshSessionIfNeeded] Error refreshing session:', error.message);
        throw error;
      }
      
      if (data.session) {
        console.log('[refreshSessionIfNeeded] Session refreshed successfully');
        await persistSession(data.session);
        return data.session;
      }
      
      return null;
    } catch (err) {
      console.error('[refreshSessionIfNeeded] Error:', err.message);
      return null;
    }
  };

  useEffect(() => {
    const restoreSession = async () => {
      try {
        setIsLoading(true);
        console.log('[restoreSession] Starting session restore');

        // Check for stored user data
        const storedUserString = await AsyncStorage.getItem(USER_STORAGE_KEY);
        const skipped = await AsyncStorage.getItem(SKIP_STORAGE_KEY);

        // Optimistic restore: a returning user goes straight into the app from
        // the locally stored profile. The session refresh + database sync
        // below still run, but in the background — startup no longer waits on
        // the network (and still works offline).
        if (storedUserString) {
          try {
            const optimisticUser = JSON.parse(storedUserString);
            if (optimisticUser?.id) {
              setUser(optimisticUser);
              setSkippedSignIn(!!optimisticUser.isGuest);
              setIsLoading(false);
            }
          } catch (parseError) {
            console.warn('[restoreSession] Stored user unreadable:', parseError.message);
          }
        }

        // Try to get persisted session
        let session = await getPersistedSession();
        
        // Refresh the session if it exists
        if (session) {
          session = await refreshSessionIfNeeded(session);
        }
        
        // If session exists, use it
        if (session && session.user) {
          console.log('[restoreSession] Valid session found, syncing with database');
          const syncedUser = await syncUserWithDatabase(session.user);
          if (syncedUser) {
            setUser(syncedUser);
            await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(syncedUser));
            setSkippedSignIn(false);
          }
        } 
        // If no session but stored user exists
        else if (storedUserString) {
          const parsedUser = JSON.parse(storedUserString);
          
          // If the stored user is not a guest, check with Supabase
          if (!parsedUser.isGuest) {
            // Try to get current session from Supabase
            const { data: { session: currentSession } } = await supabase.auth.getSession();
            
            if (currentSession) {
              // If Supabase has a session, sync and persist it
              const syncedUser = await syncUserWithDatabase(currentSession.user);
              if (syncedUser) {
                setUser(syncedUser);
                await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(syncedUser));
                await persistSession(currentSession);
                setSkippedSignIn(false);
              }
            } else {
              // No Supabase session but we have stored user, try to refresh
              console.log('[restoreSession] No current session, attempting to refresh...');
              const { data: { session: refreshedSession }, error: refreshError } = await supabase.auth.refreshSession();
              
              if (refreshedSession && !refreshError) {
                console.log('[restoreSession] Session refreshed successfully');
                const syncedUser = await syncUserWithDatabase(refreshedSession.user);
                if (syncedUser) {
                  setUser(syncedUser);
                  await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(syncedUser));
                  await persistSession(refreshedSession);
                  setSkippedSignIn(false);
                }
              } else {
                // Refresh failed, keep user data but they'll need to sign in again
                console.log('[restoreSession] Session refresh failed, user will need to sign in again');
                setUser(parsedUser);
                setSkippedSignIn(false);
              }
            }
          } else {
            // Guest user, just use stored data
            setUser(parsedUser);
            setSkippedSignIn(true);
          }
        } 
        // Create guest user if skipped sign-in
        else if (skipped === 'true') {
          const guestUser = {
            id: `guest_${Date.now()}`,
            name: 'Guest',
            email: null,
            isGuest: true,
          };
          await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(guestUser));
          setUser(guestUser);
          setSkippedSignIn(true);
        } 
        // No user info anywhere
        else {
          setUser(null);
          setSkippedSignIn(false);
        }
      } catch (err) {
        console.error('[restoreSession] Error:', err.message);
        setError('Failed to restore session');
      } finally {
        setIsLoading(false);
      }
    };

    restoreSession();

    const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
      try {
        console.log('[onAuthStateChange] Event:', event, 'Session:', !!session);
        
        if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
          if (session) {
            // No isLoading flip here: TOKEN_REFRESHED fires roughly hourly, and
            // toggling the global loading flag used to tear down the whole
            // navigation tree mid-session (blank screen, back to Home).
            await persistSession(session);
            const syncedUser = await syncUserWithDatabase(session.user);
            if (syncedUser) {
              setUser(syncedUser);
              await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(syncedUser));
              setSkippedSignIn(false);
            }
          }
        } else if (event === 'SIGNED_OUT') {
          await secureStore.deleteItemAsync(AUTH_STORAGE_KEY);
          // Don't clear the user data here to avoid forcing re-login
          // Only clear when explicitly signing out via the signOut function
        }
      } catch (err) {
        console.error('[onAuthStateChange] Error:', err.message);
        setError('Authentication state change failed');
      }
      // isLoading is owned by restoreSession (initial boot) only.
    });

    return () => authListener.subscription?.unsubscribe();
  }, []);

  const signIn = async () => {
    try {
      setError(null);
      console.log('[signIn] Initiating OAuth sign-in');
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        queryParams: {
          access_type: 'offline',
          prompt: 'consent',
        }
      });
      if (error) throw error;
      console.log('[signIn] OAuth sign-in initiated successfully');
      return true;
    } catch (err) {
      console.error('[signIn] Error:', err.message);
      setError(`Sign-in failed: ${err.message}`);
      return false;
    }
  };

  const signOut = async () => {
    try {
      setError(null);
      console.log('[signOut] Signing out user:', user?.id);
      // This device only. The default ("global") also ends the account's sessions on every other
      // device — signing out on the phone was logging people out of app.sempaihq.com.
      await supabase.auth.signOut({ scope: 'local' });
      
      // Clear all stored data on explicit sign-out
      await secureStore.deleteItemAsync(AUTH_STORAGE_KEY);
      await AsyncStorage.removeItem(USER_STORAGE_KEY);
      await AsyncStorage.removeItem(SKIP_STORAGE_KEY);
      await AsyncStorage.removeItem('walletAddress');
      await AsyncStorage.removeItem('hasReferralCode');
      
      try {
        await secureStore.deleteItemAsync('walletData');
        await secureStore.deleteItemAsync('useBiometrics');
      } catch (err) {
        console.error('[signOut] Error clearing wallet data:', err.message);
      }
      
      setUser(null);
      setSkippedSignIn(false);
      console.log('[signOut] Sign-out completed');
      return true;
    } catch (err) {
      console.error('[signOut] Error:', err.message);
      setError(`Sign-out failed: ${err.message}`);
      return false;
    }
  };

  const skipSignIn = async () => {
    try {
      setError(null);
      console.log('[skipSignIn] Creating guest user');
      await AsyncStorage.setItem(SKIP_STORAGE_KEY, 'true');
      setSkippedSignIn(true);
      const guestUser = {
        id: `guest_${Date.now()}`,
        name: 'Guest',
        email: null,
        isGuest: true,
      };
      await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(guestUser));
      setUser(guestUser);
      console.log('[skipSignIn] Guest user created:', guestUser);
      return true;
    } catch (err) {
      console.error('[skipSignIn] Error:', err.message);
      setError(`Guest sign-in failed: ${err.message}`);
      return false;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        signIn,
        signOut,
        skipSignIn,
        isAuthenticated: !!user && !user.isGuest,
        skippedSignIn,
        error,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

export default AuthContext;
