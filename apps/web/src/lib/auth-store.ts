import { create } from 'zustand';
import type { User } from '@restrobill/shared';
import { auth } from './api';

interface AuthState {
  token: string | null;
  user: User | null;
  isLoading: boolean;
  login: (userId: string, pin: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem('token'),
  user: null,
  isLoading: true,

  login: async (userId, pin) => {
    const { token, user } = await auth.login(userId, pin);
    localStorage.setItem('token', token);
    set({ token, user });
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
