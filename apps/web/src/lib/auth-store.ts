import { create } from 'zustand';
import type { User } from '@restrobill/shared';
import { auth } from './api';

interface AuthState {
  token: string | null;
  user: User | null;
  isLoading: boolean;
  /** returns true when the person must now choose a new PIN */
  login: (userId: string, pin: string, setupKey?: string) => Promise<boolean>;
  logout: () => void;
  refresh: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem('token'),
  user: null,
  isLoading: true,

  login: async (userId, pin, setupKey) => {
    const { token, user, requirePinChange } = await auth.login(userId, pin, setupKey);
    localStorage.setItem('token', token);
    set({ token, user });
    return !!requirePinChange;
  },

  logout: () => {
    localStorage.removeItem('token');
    set({ token: null, user: null });
  },

  refresh: async () => {
    const token = localStorage.getItem('token');
    if (!token) { set({ isLoading: false }); return; }
    try {
      const user = await auth.me();
      set({ token, user, isLoading: false });
    } catch {
      localStorage.removeItem('token');
      set({ token: null, user: null, isLoading: false });
    }
  },
}));
