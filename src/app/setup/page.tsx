"use client";

import { useEffect, useState } from "react";
import styles from "./page.module.css";
import { CheckCircle, Cloud, Lock, PhoneCall, QrCode, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";

function getDeliveryMessage(deliveryMethod?: string): string {
  if (deliveryMethod === 'telegram-app') {
    return 'Telegram отправил код в приложение Telegram на другом устройстве.';
  }

  if (deliveryMethod === 'sms') {
    return 'Telegram отправил код по SMS. Если SMS не пришло, подождите минуту и запросите код ещё раз.';
  }

  if (deliveryMethod === 'call') {
    return 'Telegram отправит код звонком. Введите цифры из звонка.';
  }

  if (deliveryMethod === 'email') {
    return 'Telegram отправил код на привязанную почту.';
  }

  return 'Код запрошен. Проверьте Telegram или SMS для этого номера.';
}

export default function SetupPage() {
  const [step, setStep] = useState<"phone" | "code" | "password" | "success">("phone");
  const [authMode, setAuthMode] = useState<"qr" | "phone">("qr");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [deliveryMessage, setDeliveryMessage] = useState("");
  const [qrSessionId, setQrSessionId] = useState("");
  const [qrLink, setQrLink] = useState("");
  const [qrImage, setQrImage] = useState("");
  const [qrExpiresAt, setQrExpiresAt] = useState(0);
  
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

  useEffect(() => {
    if (authMode !== "qr" || step !== "phone") return;
    void requestQrCode();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authMode, step]);

  useEffect(() => {
    if (!qrLink) {
      setQrImage("");
      return;
    }

    QRCode.toDataURL(qrLink, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 240,
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    }).then(setQrImage).catch(() => setError("Failed to render QR code."));
  }, [qrLink]);

  useEffect(() => {
    if (!qrSessionId || authMode !== "qr" || step !== "phone") return;

    const interval = window.setInterval(async () => {
      try {
        const res = await fetch("/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "qrPoll", qrSessionId }),
        });
        const data = await res.json();

        if (res.status === 410 || data.expired) {
          setError("QR-код устарел. Обновите QR-код и попробуйте снова.");
          setQrSessionId("");
          setQrLink("");
          setQrExpiresAt(0);
          return;
        }

        if (!res.ok) throw new Error(data.error);

        if (data.requiresPassword) {
          setTempSession(data.tempSession);
          setStep("password");
          return;
        }

        if (data.finalSession) {
          setFinalSession(data.finalSession);
          setStep("success");
        }
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Failed to check QR login.");
      }
    }, 2000);

    return () => window.clearInterval(interval);
  }, [authMode, qrSessionId, router, step]);

  const requestQrCode = async () => {
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "qrStart" }),
      });
      const data = await res.json();

      if (!res.ok) throw new Error(data.error);

      setQrSessionId(data.qrSessionId);
      setQrLink(data.qrLink);
      setQrExpiresAt(data.expiresAt);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to create QR code.");
    } finally {
      setLoading(false);
    }
  };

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
      if (!data.phoneCodeHash || !data.tempSession) {
        throw new Error("Telegram did not return a login code challenge. Try again.");
      }

      setTempSession(data.tempSession);
      setPhoneCodeHash(data.phoneCodeHash);
      setDeliveryMessage(data.message || getDeliveryMessage(data.deliveryMethod));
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
            <div className={styles['modeSwitch']}>
              <button
                type="button"
                className={`${styles['modeButton']} ${authMode === "qr" ? styles['activeMode'] : ""}`}
                onClick={() => setAuthMode("qr")}
              >
                <QrCode size={17} />
                QR
              </button>
              <button
                type="button"
                className={`${styles['modeButton']} ${authMode === "phone" ? styles['activeMode'] : ""}`}
                onClick={() => setAuthMode("phone")}
              >
                <PhoneCall size={17} />
                Телефон
              </button>
            </div>

            {authMode === "qr" && (
              <>
                <div className={styles['qrPanel']}>
                  {qrImage ? (
                    <img className={styles['qrImage']} src={qrImage} alt="Telegram login QR code" />
                  ) : (
                    <div className={styles['qrPlaceholder']}>{loading ? "Создание..." : "QR"}</div>
                  )}
                  {qrExpiresAt > 0 && (
                    <div className={styles['qrMeta']}>
                      Действует до {new Date(qrExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  )}
                </div>
                <button className={styles['button']} onClick={requestQrCode} disabled={loading}>
                  <RefreshCw size={18} />
                  {loading ? "Обновление..." : "Обновить QR"}
                </button>
              </>
            )}

            {authMode === "phone" && (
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
          </>
        )}

        {step === "code" && (
          <>
            {deliveryMessage && <div className={styles['infoBox']}>{deliveryMessage}</div>}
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
              Сервер сохранил сессию локально. Также можно сохранить строку ниже как <strong style={{color:"var(--text-main)"}}>TELEGRAM_SESSION</strong> в `.env.local`.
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
            <button className={styles['button']} onClick={() => router.replace('/')}>
              Открыть приложение
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
