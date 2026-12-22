import { useAuthStore } from './auth-store';

/** May the person who is logged in do this? (Only hides buttons: the server checks every action again.) */
export function useCan(): (key: string) => boolean {
  const user = useAuthStore((s) => s.user);
  return (key: string) => {
    if (!user) return false;
    if (!user.permissions) return user.role === 'admin'; // an older server without permissions
    return !!user.permissions[key]?.allow;
  };
}
