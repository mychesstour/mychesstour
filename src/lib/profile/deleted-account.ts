interface WithAccount {
  account?: { deleted_at: string | null } | null;
}

export function hasDeletedAccount(
  player: WithAccount | null | undefined,
): boolean {
  return player?.account?.deleted_at != null;
}
