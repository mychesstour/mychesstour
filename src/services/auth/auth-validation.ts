import { isUnderAdultAge } from "@/lib/auth/adult-age";
import { getTodayInTimeZone } from "@/lib/tournaments/datetime";
import type messages from "@/i18n/messages/en.json";

export type ValidationMessage = keyof (typeof messages)["Validation"];

export type PasswordRequirements = {
  minLength: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
};

export type PasswordStrength = 0 | 1 | 2 | 3 | 4 | 5;

export function checkPasswordRequirements(
  password: string,
): PasswordRequirements {
  return {
    minLength: password.length >= 8,
    hasUppercase: /[A-Z]/.test(password),
    hasLowercase: /[a-z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSymbol: /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password),
  };
}

export function getPasswordStrength(password: string): PasswordStrength {
  const reqs = checkPasswordRequirements(password);
  const met = Object.values(reqs).filter(Boolean).length as PasswordStrength;
  return met;
}

export function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email.trim());
}

export const NAME_PATTERN = /^[a-zA-ZÀ-ɏ\s'.\-/]+$/;

export type RegistrationErrors = {
  firstName?: ValidationMessage;
  lastName?: ValidationMessage;
  email?: ValidationMessage;
  password?: ValidationMessage;
  confirmPassword?: ValidationMessage;
  terms?: ValidationMessage;
  dateOfBirth?: ValidationMessage;
};

export type RegistrationFields = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  confirmPassword: string;
  termsAccepted: boolean;
  dateOfBirth: string;
};

const OLDEST_PLAUSIBLE_AGE = 120;

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

export function invalidDateOfBirthError(
  dateOfBirth: string,
  today: string = getTodayInTimeZone(),
): ValidationMessage | undefined {
  if (!dateOfBirth) return "dateOfBirthRequired";
  const oldest = `${Number(today.slice(0, 4)) - OLDEST_PLAUSIBLE_AGE}${today.slice(4)}`;
  if (
    !isCalendarDate(dateOfBirth) ||
    dateOfBirth > today ||
    dateOfBirth < oldest
  ) {
    return "dateOfBirthInvalid";
  }
  return undefined;
}

function dateOfBirthError(
  dateOfBirth: string,
  today: string = getTodayInTimeZone(),
): ValidationMessage | undefined {
  const invalid = invalidDateOfBirthError(dateOfBirth, today);
  if (invalid) return invalid;
  return isUnderAdultAge(dateOfBirth, today) ? "under18SelfAccount" : undefined;
}

export function validateRegistrationForm(fields: RegistrationFields): {
  errors: RegistrationErrors;
  isValid: boolean;
} {
  const errors: RegistrationErrors = {};

  if (!fields.firstName.trim()) {
    errors.firstName = "firstNameRequired";
  } else if (!NAME_PATTERN.test(fields.firstName.trim())) {
    errors.firstName = "firstNameCharacters";
  }
  if (!fields.lastName.trim()) {
    errors.lastName = "lastNameRequired";
  } else if (!NAME_PATTERN.test(fields.lastName.trim())) {
    errors.lastName = "lastNameCharacters";
  }
  if (!fields.email.trim()) {
    errors.email = "emailRequired";
  } else if (!validateEmail(fields.email)) {
    errors.email = "emailInvalid";
  }

  const reqs = checkPasswordRequirements(fields.password);
  const allReqsMet = Object.values(reqs).every(Boolean);
  if (!fields.password) {
    errors.password = "passwordRequired";
  } else if (!allReqsMet) {
    errors.password = "passwordRequirements";
  }

  if (!fields.confirmPassword) {
    errors.confirmPassword = "confirmPasswordRequired";
  } else if (fields.password !== fields.confirmPassword) {
    errors.confirmPassword = "passwordsMismatch";
  }

  if (!fields.termsAccepted) {
    errors.terms = "termsRequired";
  }

  const dobError = dateOfBirthError(fields.dateOfBirth);
  if (dobError) {
    errors.dateOfBirth = dobError;
  }

  return { errors, isValid: Object.keys(errors).length === 0 };
}

export function isRegistrationFormSubmittable(
  fields: RegistrationFields,
): boolean {
  const reqs = checkPasswordRequirements(fields.password);
  const allReqsMet = Object.values(reqs).every(Boolean);
  return (
    fields.firstName.trim().length > 0 &&
    fields.lastName.trim().length > 0 &&
    validateEmail(fields.email) &&
    allReqsMet &&
    fields.password === fields.confirmPassword &&
    fields.termsAccepted &&
    dateOfBirthError(fields.dateOfBirth) === undefined
  );
}

export type LoginFields = {
  email: string;
  password: string;
  keepSignedIn: boolean;
};

export type LoginErrors = {
  email?: ValidationMessage;
  password?: ValidationMessage;
};

export function validateLoginForm(fields: LoginFields): {
  errors: LoginErrors;
  isValid: boolean;
} {
  const errors: LoginErrors = {};

  if (!fields.email.trim()) {
    errors.email = "emailRequired";
  } else if (!validateEmail(fields.email)) {
    errors.email = "emailInvalid";
  }

  if (!fields.password) {
    errors.password = "passwordRequired";
  }

  return { errors, isValid: Object.keys(errors).length === 0 };
}

export function isLoginFormSubmittable(fields: LoginFields): boolean {
  return validateEmail(fields.email) && fields.password.length > 0;
}

export type UpdatePasswordErrors = {
  password?: ValidationMessage;
  confirmPassword?: ValidationMessage;
};

export function validateUpdatePasswordForm(
  password: string,
  confirmPassword: string,
): { errors: UpdatePasswordErrors; isValid: boolean } {
  const errors: UpdatePasswordErrors = {};

  const reqs = checkPasswordRequirements(password);
  const allReqsMet = Object.values(reqs).every(Boolean);
  if (!password) {
    errors.password = "passwordRequired";
  } else if (!allReqsMet) {
    errors.password = "passwordRequirements";
  }

  if (!confirmPassword) {
    errors.confirmPassword = "confirmPasswordRequired";
  } else if (password !== confirmPassword) {
    errors.confirmPassword = "passwordsMismatch";
  }

  return { errors, isValid: Object.keys(errors).length === 0 };
}

export type ForgotPasswordErrors = {
  email?: ValidationMessage;
};

export function validateForgotPasswordForm(email: string): {
  errors: ForgotPasswordErrors;
  isValid: boolean;
} {
  const errors: ForgotPasswordErrors = {};

  if (!email.trim()) {
    errors.email = "emailRequired";
  } else if (!validateEmail(email)) {
    errors.email = "emailInvalid";
  }

  return { errors, isValid: Object.keys(errors).length === 0 };
}
