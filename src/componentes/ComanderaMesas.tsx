import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { supabase } from "../supabase";

type Solicitud = {
  id: string;
  comercio_id: string;
  mesa_id: string;
  numero_mesa: number;
  estado: string;
  requested_at: string;
};

type Sesion = {
  id: string;
  comercio_id: string;
  mesa_id: string;
  numero_mesa: number;
  estado: string;
  opened_at: string;
  presence_confirmed_at: string | null;
};

type AuthUser = {
  id: string;
  email?: string;
};

function formatHora(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString();
}

export default function ComanderaMesas() {
  const { comercio_slug } = useParams();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [comercioId, setComercioId] = useState<string | null>(null);
  const [comercioError, setComercioError] = useState<string | null>(null);

  const [solicitudes, setSolicitudes] = useState<Solicitud[]>([]);
  const [sesiones, setSesiones] = useState<Sesion[]>([]);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [staffAuthorized, setStaffAuthorized] = useState<boolean | null>(null);

  useEffect(() => {
    let activo = true;

    async function checkUser() {
      const { data } = await supabase.auth.getUser();
      if (!activo) return;

      const authUser = data.user;
      setUser(
        authUser
          ? { id: authUser.id, email: authUser.email ?? undefined }
          : null,
      );
      setAuthChecking(false);
    }

    checkUser();

    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        const authUser = session?.user;
        setUser(
          authUser
            ? { id: authUser.id, email: authUser.email ?? undefined }
            : null,
        );
      },
    );

    return () => {
      activo = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let activo = true;

    async function loadComercio() {
      setComercioId(null);
      setComercioError(null);
      if (!comercio_slug) return;

      const { data, error } = await supabase
        .from("comercios")
        .select("id, slug")
        .eq("slug", comercio_slug)
        .single();

      if (!activo) return;

      if (error || !data) {
        setComercioError(`No se encontró el comercio ${comercio_slug}.`);
        return;
      }

      setComercioId(data.id);
    }

    loadComercio();
    return () => {
      activo = false;
    };
  }, [comercio_slug]);

  const refresh = useCallback(async () => {
    if (!comercioId || !user) return;

    const authorizedRes = await supabase.rpc("is_personal_comandera", {
      p_comercio_id: comercioId,
    });
    const authorized = authorizedRes.data === true;
    setStaffAuthorized(authorized);

    if (!authorized) {
      setSolicitudes([]);
      setSesiones([]);
      return;
    }

    const solicitudesRes = await supabase
      .from("solicitudes_mesa")
      .select("*")
      .eq("comercio_id", comercioId)
      .eq("estado", "esperando")
      .order("requested_at", { ascending: true });

    if (solicitudesRes.error) console.error(solicitudesRes.error);
    else setSolicitudes((solicitudesRes.data ?? []) as Solicitud[]);

    const sesionesRes = await supabase
      .from("mesa_sesiones")
      .select("*")
      .eq("comercio_id", comercioId)
      .eq("estado", "activa")
      .order("opened_at", { ascending: true });

    if (sesionesRes.error) console.error(sesionesRes.error);
    else setSesiones((sesionesRes.data ?? []) as Sesion[]);
  }, [comercioId, user]);

  useEffect(() => {
    let activo = true;

    async function poll() {
      if (activo) await refresh();
    }

    void poll();
    const timer = setInterval(() => void poll(), 3000);
    return () => {
      activo = false;
      clearInterval(timer);
    };
  }, [refresh]);

  async function handleLogin(event: FormEvent) {
    event.preventDefault();
    setLoginError(null);
    setLoggingIn(true);

    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error) {
      setLoginError(error.message);
    } else {
      setPassword("");
    }
    setLoggingIn(false);
  }

  async function run(key: string, label: string, fn: () => PromiseLike<{ error: unknown }>) {
    setWorking(key);
    setMensaje(null);

    const { error } = await fn();

    if (error) {
      console.error(error);
      setMensaje(`No se pudo ${label}.`);
    }

    setWorking(null);
    await refresh();
  }

  if (authChecking) return <main>Comprobando acceso...</main>;

  if (!user) {
    return (
      <main style={{ maxWidth: 420, margin: "40px auto", padding: 20 }}>
        <h1>Comandera</h1>
        <p>Entrá con tu usuario de Supabase Auth.</p>

        <form onSubmit={handleLogin}>
          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              required
              style={{ display: "block", width: "100%", margin: "8px 0 16px" }}
            />
          </label>

          <label>
            Contraseña
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
              style={{ display: "block", width: "100%", margin: "8px 0 16px" }}
            />
          </label>

          {loginError && <p role="alert">{loginError}</p>}

          <button type="submit" disabled={loggingIn}>
            {loggingIn ? "Entrando..." : "Entrar"}
          </button>
        </form>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: 24 }}>
      <header style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
        <div>
          <h1>Comandera · Mesas</h1>
          <p>{comercio_slug} · {user.email}</p>
        </div>
        <button type="button" onClick={() => supabase.auth.signOut()}>
          Salir
        </button>
      </header>

      {mensaje && <p role="alert">{mensaje}</p>}
      {comercioError && <p role="alert">{comercioError}</p>}

      {comercioId && staffAuthorized === false && (
        <p role="alert">
          Tu usuario no tiene `personal_comandera` activo para este comercio.
        </p>
      )}

      <section>
        <h2>Mesas esperando</h2>
        {solicitudes.length === 0 && <p>No hay mesas esperando.</p>}

        {solicitudes.map((solicitud) => (
          <article
            key={solicitud.id}
            style={{ border: "1px solid #ddd", borderRadius: 12, padding: 16, margin: "12px 0" }}
          >
            <h3>Mesa {solicitud.numero_mesa}</h3>
            <p>Solicitud recibida · {formatHora(solicitud.requested_at)}</p>
            <p>Personal: verificar que haya clientes en la mesa.</p>

            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                disabled={working === solicitud.id}
                onClick={() =>
                  run(solicitud.id, "aceptar mesa", () =>
                    supabase.rpc("aceptar_mesa", {
                      p_solicitud_id: solicitud.id,
                    }),
                  )
                }
              >
                Aceptar / Desbloquear mesa
              </button>

              <button
                type="button"
                disabled={working === solicitud.id}
                onClick={() =>
                  run(solicitud.id, "rechazar mesa", () =>
                    supabase.rpc("rechazar_mesa", {
                      p_solicitud_id: solicitud.id,
                      p_reason: null,
                    }),
                  )
                }
              >
                Rechazar
              </button>
            </div>
          </article>
        ))}
      </section>

      <section>
        <h2>Mesas activas</h2>
        {sesiones.length === 0 && <p>No hay mesas activas.</p>}

        {sesiones.map((sesion) => (
          <article
            key={sesion.id}
            style={{ border: "1px solid #ddd", borderRadius: 12, padding: 16, margin: "12px 0" }}
          >
            <h3>Mesa {sesion.numero_mesa}</h3>
            <p>Habilitada · {formatHora(sesion.opened_at)}</p>

            <button
              type="button"
              disabled={working === sesion.id}
              onClick={() =>
                run(sesion.id, "cerrar mesa", () =>
                  supabase.rpc("cerrar_mesa", {
                    p_mesa_id: sesion.mesa_id,
                  }),
                )
              }
            >
              Cerrar mesa
            </button>
          </article>
        ))}
      </section>
    </main>
  );
}
