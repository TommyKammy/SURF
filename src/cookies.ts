export type CookieSameSite = 'Strict' | 'Lax';

interface CookieOptions {
  name: string;
  value: string;
  path: string;
  sameSite: CookieSameSite;
  maxAge: number;
}

export function cookieHeader({ name, value, path, sameSite, maxAge }: CookieOptions) {
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}; Secure`;
}

// Development uses unencrypted http://127.0.0.1, where some browsers do not
// store Secure cookies. Remove only the trailing Secure attribute.
export function relaxDevelopmentCookies(response: Response): Response {
  const cookies = response.headers.getSetCookie();
  if (cookies.length === 0) return response;
  const relaxed = new Response(response.body, response);
  relaxed.headers.delete('set-cookie');
  for (const cookie of cookies) {
    relaxed.headers.append('set-cookie', cookie.endsWith('; Secure') ? cookie.slice(0, -'; Secure'.length) : cookie);
  }
  return relaxed;
}
