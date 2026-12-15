import { useState, useEffect, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { getCapacitorPlatform } from "../../utils/constants";
import { useToastStore } from "../../stores/toastStore";
import { type RememberIntent, canRememberLogin, finishLogin, loadRememberedLogin } from "../../utils/rememberedLogin";
import { passwordManagerServer, choosePassword, finishPasswordLogin, usernameForLogin } from "../../utils/passwordManager";

export function useRememberedLogin(isReturning: boolean, onSignedIn: () => void) {
  const { t } = useTranslation("auth");
  const login = useAuthStore((s) => s.login);
  const isLoading = useAuthStore((s) => s.isLoading);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);
  const usernameInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const touched = useRef(false);
  const submitting = useRef(false);
  // Only a provider selection proves this password is already in the provider.
  const selectedLogin = useRef<{ username: string; password: string } | null>(null);
  const pickerOpen = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const passwordServer = passwordManagerServer();
  const canRemember = canRememberLogin();
  const [readFailed, setReadFailed] = useState(false);
  const [remember, setRemember] = useState<RememberIntent>("keep");
  const [showPassword, setShowPassword] = useState(false);

  const pickAccount = useCallback(async (automatic: boolean) => {
    const username = usernameInput.current;
    const password = passwordInput.current;
    if (!username || !password || pickerOpen.current || submitting.current) return;
    if (automatic && (touched.current || username.value || password.value)) return;
    touched.current = true;
    pickerOpen.current = true;
    setChoosing(true);
    try {
      const choice = await choosePassword(automatic);
      if (usernameInput.current !== username || passwordInput.current !== password) return;
      if (choice.status === "cancelled") return;
      if (choice.status !== "selected") {
        if (!automatic || choice.status === "wrongServer") {
          useToastStore.getState().addToast("info", t(choice.status === "empty" ? "noSavedAccounts" : "differentServer"));
        }
        return;
      }
      if (automatic && (username.value || password.value)) return;
      setShowPassword(false);
      username.value = choice.username;
      password.value = choice.password;
      selectedLogin.current = { username: choice.username, password: choice.password };
      clearError();
    } catch {
      if (!automatic && usernameInput.current === username) {
        useToastStore.getState().addToast("error", t("passwordManagerUnavailable"));
      }
    } finally {
      pickerOpen.current = false;
      setChoosing(false);
    }
  }, [clearError, t]);

  useEffect(() => {
    if (!canRemember || touched.current) return;
    let cancelled = false;
    async function fillLogin() {
      const saved = await loadRememberedLogin().catch(() => {
        if (!cancelled) setReadFailed(true);
        return null;
      });
      const username = usernameInput.current;
      const password = passwordInput.current;
      // Some autofill providers update the DOM without dispatching an input event.
      if (cancelled || touched.current || !username || !password || username.value || password.value) return;
      if (saved) {
        username.value = saved.username;
        password.value = saved.password;
        setRemember("save");
      } else if (passwordServer && isReturning && getCapacitorPlatform() === "android") {
        await pickAccount(true);
      }
    }
    void fillLogin();
    return () => { cancelled = true; };
  }, [canRemember, passwordServer, isReturning, pickAccount]);

  function persistLogin(username: string, password: string, keyboardAccount = false) {
    if (passwordServer) {
      const original = selectedLogin.current;
      const same = original?.username.toLowerCase() === username.toLowerCase() && original.password === password;
      selectedLogin.current = null;
      const source = keyboardAccount || same ? "provider" : "manual";
      void finishPasswordLogin({ username, password }, source).catch(() => {
        useToastStore.getState().addToast("error", t("passwordManagerSaveFailed"));
      });
    }
    // The route may already have changed. Storage failures cannot undo sign-in.
    void finishLogin({ username, password }, remember).catch(() => {
      useToastStore.getState().addToast("error", t(remember === "save" ? "rememberSaveFailed" : "rememberClearFailed"));
    });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isLoading || choosing || submitting.current) return;
    const username = usernameInput.current?.value.trim();
    const password = passwordInput.current?.value;
    if (!username || !password) return;
    const loginName = usernameForLogin(username);
    if (!loginName) {
      useToastStore.getState().addToast("error", t("differentServer"));
      return;
    }
    touched.current = true;
    submitting.current = true;
    try {
      if (!await login(loginName, password)) return;
      persistLogin(loginName, password, loginName !== username);
      onSignedIn();
    } finally {
      submitting.current = false;
    }
  }

  function handleInputChange() {
    touched.current = true;
    if (error) clearError();
  }

  function changeRemember(checked: boolean) {
    touched.current = true;
    setRemember(checked ? "save" : "forget");
  }

  return {
    usernameInput, passwordInput, showPassword, setShowPassword, choosing, isLoading,
    canRemember, readFailed, error, remember, changeRemember, passwordServer,
    pickAccount, persistLogin, handleSubmit, handleInputChange,
  };
}
