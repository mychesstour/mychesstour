export function hasDates<
  T extends { start_date: string | null; end_date: string | null },
>(t: T): t is T & { start_date: string; end_date: string } {
  return t.start_date !== null && t.end_date !== null;
}

export function hasDeadline<T extends { registration_deadline: string | null }>(
  t: T,
): t is T & { registration_deadline: string } {
  return t.registration_deadline !== null;
}
