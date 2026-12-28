import { useCallback, useEffect, useRef, useState } from "react";

export const FORM_ERROR = { "data-form-error": "", tabIndex: -1 } as const;

export function errorAttributes(
  errorId: string,
  error: unknown,
  hintId?: string,
): { "aria-invalid": boolean; "aria-describedby": string | undefined } {
  const describedBy = [error ? errorId : null, hintId].filter(Boolean);
  return {
    "aria-invalid": Boolean(error),
    "aria-describedby": describedBy.join(" ") || undefined,
  };
}

function focusFirstError(form: HTMLElement) {
  const errors = Array.from(
    form.querySelectorAll<HTMLElement>(
      '[aria-invalid="true"], [data-form-error]',
    ),
  );
  const first =
    errors.find((element) => !element.matches(":disabled")) ?? errors.at(0);
  first?.focus({ preventScroll: true });
  first?.scrollIntoView({ block: "center", behavior: "instant" });
}

export function useShowFirstError<T extends HTMLElement>() {
  const formRef = useRef<T>(null);
  const [attempts, setAttempts] = useState(0);

  useEffect(() => {
    if (attempts > 0 && formRef.current) focusFirstError(formRef.current);
  }, [attempts]);

  const showFirstError = useCallback(() => setAttempts((n) => n + 1), []);
  return [formRef, showFirstError] as const;
}
