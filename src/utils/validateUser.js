// something@something.something, with no spaces
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const ROLES = ['employer', 'candidate'];

// Returns an error message, or null when the sign-up details are valid
export function validateUser({ name, email, password, role }) {
  if (typeof name !== 'string' || name.trim() === '') return 'name is required';
  if (name.trim().length > 100) return 'name must be 100 characters or fewer';
  if (typeof email !== 'string' || email.length > 254 || !EMAIL.test(email.trim())) {
    return 'email must be a valid email address';
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return 'password must be between 8 and 128 characters';
  }
  if (!ROLES.includes(role)) return `role must be one of: ${ROLES.join(', ')}`;
  return null;
}
