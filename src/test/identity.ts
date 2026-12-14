export function appIdFor(authUserId: string): string {
  return `app-${authUserId}`;
}

export function playerIdFor(appUserId: string): string {
  return `player-${appUserId}`;
}
