export type AppIconSwitchResult = {
  ok: boolean;
  iconName: string | null;
  error?: string;
};

export type AppIconSwitcherModuleEvents = Record<string, never>;
