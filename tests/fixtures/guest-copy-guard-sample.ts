// Sample source for the guest copy guard's own test (tests/guest-checkout-copy.test.ts). Never imported.
export function guestReachable(n: number): string[] {
  return ["double", 'single', `template ${n} tail`, `plain template`];
}

export function staffOnly(): string {
  return "staff only";
}
