export function personName(person, fallback) {
  if (person === null) {
    return fallback;
  }
  if (person.displayName) {
    return person.displayName;
  }
  if (person.username) {
    return person.username;
  }
  return fallback;
}
