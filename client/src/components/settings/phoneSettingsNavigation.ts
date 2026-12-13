import { createContext, useContext, useLayoutEffect } from "react";

type PhoneNavigation = {
  drafts: Map<symbol, boolean>;
  details: Set<() => void>;
  back: () => void;
};

export const PhoneSettingsNavigation = createContext<PhoneNavigation | null>(null);

// Keep sensitive values in their forms. The page only needs to know whether leaving is safe.
export function useSettingsDraft(dirty: boolean, saving = false) {
  const navigation = useContext(PhoneSettingsNavigation);
  useLayoutEffect(() => {
    if (!navigation || (!dirty && !saving)) return;
    const key = Symbol();
    navigation.drafts.set(key, saving);
    return () => { navigation.drafts.delete(key); };
  }, [navigation, dirty, saving]);
}

export function useSettingsDetail(onBack: () => void, enabled = true) {
  const navigation = useContext(PhoneSettingsNavigation);
  useLayoutEffect(() => {
    if (!enabled || !navigation) return;
    navigation.details.add(onBack);
    return () => { navigation.details.delete(onBack); };
  }, [navigation, enabled, onBack]);
  return navigation?.back;
}
