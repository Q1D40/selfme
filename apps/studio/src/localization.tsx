import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { DesktopAPI } from "../../../packages/contracts/src/contracts.ts";
import {
  isAppLanguage,
  resolveAppLocale,
  type AppLanguage,
  type AppLocale,
  type LanguagePreference,
} from "../../../packages/contracts/src/language.ts";
import {
  formatAppText,
  translateAppText,
} from "../../../packages/contracts/src/localization.ts";
const fallback: LanguagePreference = {
  revision: -1,
  language: "system",
  locale: "zh-CN",
};
const Context = createContext({
  ...fallback,
  pending: false,
  choose: async (_value: AppLanguage) =>
    ({
      ok: true as const,
      value: null,
    }) as import("../../../packages/contracts/src/contracts.ts").Reply<null>,
});
function savedLanguage(storage?: Storage): AppLanguage {
  try {
    const value = JSON.parse(
      storage?.getItem("selfme-app-language") ?? '"system"',
    );
    return isAppLanguage(value) ? value : "system";
  } catch {
    return "system";
  }
}
export function LanguageProvider({
  client,
  storage,
  children,
}: {
  client: DesktopAPI;
  storage?: Storage;
  children: ReactNode;
}) {
  const service = client.preferences;
  const [view, setView] = useState<LanguagePreference>(() => {
    const native = service?.read();
    if (native && native.revision >= 0) return native;
    const language = savedLanguage(storage);
    return {
      revision: -1,
      language,
      locale: resolveAppLocale(
        language,
        typeof navigator === "undefined" ? ["zh-CN"] : navigator.languages,
      ),
    };
  });
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!service) return;
    const receive = (next: LanguagePreference) =>
      setView((old) => (next.revision >= old.revision ? next : old));
    if (service.read().revision >= 0) receive(service.read());
    const stop = service.onChange(receive);
    void service.refresh().catch(() => {});
    return stop;
  }, [service]);
  useEffect(() => {
    document.documentElement.lang = view.locale;
    try {
      storage?.setItem("selfme-app-language", JSON.stringify(view.language));
    } catch {
      /* The host remains authoritative. */
    }
  }, [view.locale, view.language, storage]);
  useEffect(() => {
    const update = () => {
      if (service) void service.refresh().catch(() => {});
      else
        setView((old) => ({
          ...old,
          locale: resolveAppLocale(old.language, navigator.languages),
        }));
    };
    window.addEventListener("languagechange", update);
    return () => window.removeEventListener("languagechange", update);
  }, [service]);
  const choose = useCallback(
    async (language: AppLanguage) => {
      setPending(true);
      try {
        if (service) {
          const reply = await service.setLanguage(language);
          if (reply.ok) setView(service.read());
          return reply;
        }
        setView((old) => ({
          revision: old.revision + 1,
          language,
          locale: resolveAppLocale(language, navigator.languages),
        }));
        return { ok: true as const, value: null };
      } finally {
        setPending(false);
      }
    },
    [service],
  );
  return (
    <Context.Provider
      value={useMemo(
        () => ({ ...view, pending, choose }),
        [view, pending, choose],
      )}
    >
      {children}
    </Context.Provider>
  );
}
export const useLanguage = () => useContext(Context);
export function useT() {
  const { locale } = useLanguage();
  return useCallback(
    (source: string | null | undefined, ...values: unknown[]) =>
      values.length
        ? formatAppText(source ?? "", values, locale)
        : translateAppText(source ?? "", locale),
    [locale],
  );
}
export function useLocale(): AppLocale {
  return useLanguage().locale;
}
