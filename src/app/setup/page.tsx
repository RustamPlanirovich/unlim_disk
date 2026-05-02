"use client";

import { useEffect, useState } from "react";
import styles from "./page.module.css";
import { Cloud, Lock, PhoneCall, CheckCircle } from "lucide-react";
import { useRouter } from "next/navigation";

export default function SetupPage() {
  const [step, setStep] = useState<"phone" | "code" | "password" | "success">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  
  // State to hold telegram auth process data
  const [tempSession, setTempSession] = useState("");
  const [phoneCodeHash, setPhoneCodeHash] = useState("");
  const [finalSession, setFinalSession] = useState("");

  const router = useRouter();

  useEffect(() => {
    fetch('/api/auth').then(r => r.json()).then(data => {
      if (data.authenticated) router.replace('/');
    }).catch(() => {});
  }, [router]);

  const requestPhoneCode = async () => {
    if (!phone) return;
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sendCode", phoneNumber: phone }),
      });
      const data = await res.json();
      
      if (!res.ok) throw new Error(data.error);

      setTempSession(data.tempSession);
      setPhoneCodeHash(data.phoneCodeHash);
      setStep("code");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send code.");
    } finally {
      setLoading(false);
    }
  };

  const submitCode = async () => {
    if (!code) return;
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          action: "signIn", 
          phoneNumber: phone,
          phoneCode: code,
          phoneCodeHash,
          tempSession
        }),
      });
      const data = await res.json();
      
      if (!res.ok) throw new Error(data.error);

      if (data.requiresPassword) {
        setTempSession(data.tempSession);
        setStep("password");
        return;
      }

      setFinalSession(data.finalSession);
      setStep("success");
      router.replace('/');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to sign in.");
    } finally {
      setLoading(false);
    }
  };

  const submitPassword = async () => {
    if (!password) return;
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          action: "checkPassword", 
          password,
          tempSession
        }),
      });
      const data = await res.json();
      
      if (!res.ok) throw new Error(data.error);

      setFinalSession(data.finalSession);
      setStep("success");
      router.replace('/');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Incorrect password.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles['container']}>
      <div className={styles['setupCard']}>
        <div className={styles['brand']}>
          <Cloud className={styles['brandIcon']} size={32} />
          <span>Настройка Telegram Drive</span>
        </div>

        {step !== "success" && (
          <p className={styles['title']}>Войдите в аккаунт для генерации серверных ключей.</p>
        )}

        {error && <div className={styles['errorBox']}>{error}</div>}

        {step === "phone" && (
          <>
            <div className={styles['formGroup']}>
              <label>Номер телефона</label>
              <input
                type="text"
                className={styles['input']}
                placeholder="+79001234567"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                disabled={loading}
              />
            </div>
            <button className={styles['button']} onClick={requestPhoneCode} disabled={loading || !phone}>
              <PhoneCall size={18} />
              {loading ? "Отправка кода..." : "Отправить код"}
            </button>
          </>
        )}

        {step === "code" && (
          <>
            <div className={styles['formGroup']}>
              <label>Код из Telegram</label>
              <input
                type="text"
                className={styles['input']}
                placeholder="12345"
                value={code}
                onChange={e => setCode(e.target.value)}
                disabled={loading}
              />
            </div>
            <button className={styles['button']} onClick={submitCode} disabled={loading || !code}>
              <Lock size={18} />
              {loading ? "Проверка..." : "Войти"}
            </button>
          </>
        )}

        {step === "password" && (
          <>
            <div className={styles['formGroup']}>
              <label>Пароль двухэтапной проверки</label>
              <input
                type="password"
                className={styles['input']}
                placeholder="Ваш пароль 2FA"
                value={password}
                onChange={e => setPassword(e.target.value)}
                disabled={loading}
              />
            </div>
            <button className={styles['button']} onClick={submitPassword} disabled={loading || !password}>
              <Lock size={18} />
              {loading ? "Проверка..." : "Разблокировать"}
            </button>
          </>
        )}

        {step === "success" && (
          <div className={styles['successBox']}>
            <CheckCircle size={48} color="#22c55e" style={{ margin: "0 auto" }} />
            <h3 style={{ color: "var(--text-main)" }}>Авторизация завершена!</h3>
            <p style={{ color: "var(--text-muted)", fontSize: "0.9rem" }}>
              Скопируйте строку сессии ниже и сохраните её в переменных окружения Vercel как <strong style={{color:"var(--text-main)"}}>TELEGRAM_SESSION</strong>, или вставьте в файл `.env.local` и перезапустите сервер.
            </p>
            <div className={styles['sessionStringBox']} onClick={(e) => {
              const selection = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(e.currentTarget);
              selection?.removeAllRanges();
              selection?.addRange(range);
            }}>
              {finalSession}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
