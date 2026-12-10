export const lines = (value?: string[]) => (value ?? []).join("\n");
export const fromLines = (value: string) => (value ? value.split("\n") : []);
