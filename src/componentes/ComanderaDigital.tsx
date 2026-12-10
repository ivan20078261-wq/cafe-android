import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { supabase } from "../supabase";
import {
  optimizedImageSrcSet,
  optimizedImageUrl,
  restoreOriginalImage,
} from "../imageOptimizer";
import ProductModal from "./ProductModal";
import ChatBarista from "./ChatBarista";
import {
  categoriasDeItems,
  etiquetaDe,
  type MenuItem,
} from "./menu";
import type { OrderItem } from "./ProductModal";

const PASOS = [
  {
    estado: "pendiente",
    label: "Recibido",
    icono: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
    ),
  },
  {
    estado: "preparando",
    label: "Preparando",
    icono: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6Z" />
        <line x1="6" y1="17" x2="18" y2="17" />
      </svg>
    ),
  },
  {
    estado: "entregado",
    label: "Listo",
    icono: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8 5.8 21.3l2.4-7.4L2 9.4h7.6z" />
      </svg>
    ),
  },
];

function nombreComercio(slug: string | undefined): string {
  if (!slug) return "Café Central";
  return (
    {
      "cafe-central": "Café Central",
      "panaderia-sol": "Panadería El Sol",
      "resto-verde": "Restó Verde",
    }[slug] ?? "Comercio"
  );
}

function formatARS(amount: number) {
  return "$" + amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

type TableStatus =
  | "checking"
  | "inactive"
  | "waiting"
  | "active"
  | "rejected"
  | "closed";

export default function ComanderaDigital() {
  const { comercio_slug, numero_mesa } = useParams();
  const mesa =
    numero_mesa && /^[1-9]\d*$/.test(numero_mesa)
      ? parseInt(numero_mesa, 10)
      : null;
  const storageKey = `pedido_${comercio_slug}_${numero_mesa}`;
  const [productos, setProductos] = useState<MenuItem[]>([]);
  const [selectedCafe, setSelectedCafe] = useState<MenuItem | null>(null);
  const [pedido, setPedido] = useState<OrderItem[]>([]);
  const [showPedido, setShowPedido] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [chatAbierto, setChatAbierto] = useState(false);
  const [verSeguimiento, setVerSeguimiento] = useState(false);

  const [pedidoId, setPedidoId] = useState<string | number | null>(() => {
    return localStorage.getItem(storageKey) || null;
  });
  const [pedidoEstado, setPedidoEstado] = useState<string | null>(null);
  const [cargandoMenu, setCargandoMenu] = useState(true);
  const [errorMenu, setErrorMenu] = useState<string | null>(null);

  const [comercioId, setComercioId] = useState<string | null>(null);
  const [llamadaMsg, setLlamadaMsg] = useState<string | null>(null);

  const [sessionStatus, setSessionStatus] = useState<TableStatus>("checking");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [activationRequestId, setActivationRequestId] = useState<string | null>(null);
  const clientRequestIdRef = useRef<string | null>(null);

  /* ── Toast ───────────────────────────────────────────── */
  const [toastMensaje, setToastMensaje] = useState("");
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mostrarToast = (mensaje: string) => {
    setToastMensaje(mensaje);
    setToastVisible(true);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastVisible(false);
      toastTimerRef.current = null;
    }, 2200);
  };

  function getClientRequestId() {
    if (!clientRequestIdRef.current) {
      clientRequestIdRef.current = crypto.randomUUID();
    }
    return clientRequestIdRef.current;
  }

  const categorias = useMemo(() => categoriasDeItems(productos), [productos]);
  const totalPedido = pedido.reduce((s, i) => s + i.precio, 0);
  const cantidadPedido = pedido.reduce((s, i) => s + i.cantidad, 0);

  useEffect(() => {
    document.title = `Comandera Digital - ${nombreComercio(comercio_slug)}`;
  }, [comercio_slug]);

  useEffect(() => {
    let activo = true;

    async function init() {
      if (!comercio_slug) return;

      setCargandoMenu(true);
      setErrorMenu(null);

      const { data: items, error: errItems } = await supabase
        .from("productos")
        .select(
          "id, nombre, descripcion, precio_base, categoria, imagen_url, comercio_id, comercios!inner(slug)",
        )
        .eq("comercios.slug", comercio_slug)
        .order("nombre", { ascending: true });

      if (!activo) return;

      if (errItems) {
        setErrorMenu("No se pudo cargar el menú. Intentá de nuevo.");
      } else if (items && items.length > 0) {
        setProductos(
          items.map((p) => ({
            id: p.id,
            nombre: p.nombre,
            descripcion: p.descripcion || "",
            precio: Number(p.precio_base),
            categoria: p.categoria,
            imagen_url: p.imagen_url || undefined,
          })),
        );
        setComercioId(items[0].comercio_id);
      } else {
        const { data: comercio, error: errComercio } = await supabase
          .from("comercios")
          .select("id")
          .eq("slug", comercio_slug)
          .single();

        if (!activo) return;

        if (errComercio || !comercio) {
          setErrorMenu("No se encontró el comercio.");
          setCargandoMenu(false);
          return;
        }

        setProductos([]);
        setComercioId(comercio.id);
      }
      setCargandoMenu(false);
    }

    init();
    return () => {
      activo = false;
    };
  }, [comercio_slug]);

  useEffect(() => {
    if (!pedidoId) return;
    supabase
      .from("pedidos")
      .select("estado")
      .eq("id", pedidoId)
      .maybeSingle()
      .then(({ data }: { data: { estado?: string } | null }) => {
        if (data?.estado) setPedidoEstado(data.estado);
      });
  }, [pedidoId]);

  useEffect(() => {
    if (!pedidoId) return;
    const canal = supabase
      .channel(`pedido-${pedidoId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "pedidos",
          filter: `id=eq.${pedidoId}`,
        },
        (payload: { new: { estado?: string } }) => {
          setPedidoEstado(payload.new.estado ?? null);
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(canal);
    };
  }, [pedidoId]);

  const checkTableStatus = useCallback(async (): Promise<TableStatus | null> => {
    if (!comercio_slug || !mesa) {
      setSessionStatus("rejected");
      setSessionId(null);
      return null;
    }

    const { data, error } = await supabase.rpc("obtener_estado_mesa", {
      p_comercio_slug: comercio_slug,
      p_numero_mesa: mesa,
    });

    if (error) {
      console.error("Error al consultar habilitación de mesa:", error);
      return null;
    }

    const result = (data ?? {}) as {
      status?: string;
      session_id?: string | null;
      request_id?: string | null;
    };
    const status = (result.status ?? "inactive") as TableStatus;

    setSessionStatus(status);
    setSessionId(result.session_id ?? null);
    setActivationRequestId(result.request_id ?? null);

    return status;
  }, [comercio_slug, mesa]);

  const requestActivation = useCallback(async () => {
    if (!comercio_slug || !mesa) {
      setSessionStatus("rejected");
      return;
    }

    setSessionStatus("checking");

    const { data, error } = await supabase.rpc("solicitar_mesa", {
      p_comercio_slug: comercio_slug,
      p_numero_mesa: mesa,
    });

    if (error) {
      console.error("Error al solicitar habilitación de mesa:", error);
      setSessionStatus("rejected");
      return;
    }

    const result = (data ?? {}) as {
      status?: string;
      session_id?: string | null;
      request_id?: string | null;
    };

    if (result.status === "active") {
      setSessionStatus("active");
      setSessionId(result.session_id ?? null);
      setActivationRequestId(null);
      return;
    }

    if (result.status === "waiting") {
      setSessionStatus("waiting");
      setSessionId(null);
      setActivationRequestId(result.request_id ?? null);
      return;
    }

    setSessionStatus("rejected");
    setSessionId(null);
  }, [comercio_slug, mesa]);

  useEffect(() => {
    let activo = true;

    async function start() {
      if (!comercio_slug || !mesa) {
        setSessionStatus("rejected");
        return;
      }

      const status = await checkTableStatus();
      if (!activo || status === null) return;

      if (status === "inactive") {
        await requestActivation();
      }
    }

    start();

    const timer = setInterval(() => {
      if (activo) void checkTableStatus();
    }, 3000);

    return () => {
      activo = false;
      clearInterval(timer);
    };
  }, [checkTableStatus, comercio_slug, mesa, requestActivation]);

  function handleAdd(item: OrderItem) {
    setPedido((prev) => [...prev, item]);
    setSelectedCafe(null);
    setShowPedido(true);
    mostrarToast(`Agregaste ${item.cafe.nombre}`);
  }

  function cambiarCantidad(index: number, delta: number) {
    setPedido((prev) =>
      prev.map((item, i) => {
        if (i !== index) return item;
        const nuevo = item.cantidad + delta;
        const cant = Math.max(1, Math.min(99, nuevo));
        const precioUnitario = item.precio / item.cantidad;
        return {
          ...item,
          cantidad: cant,
          precio: Math.round(precioUnitario * cant),
        };
      }),
    );
  }

  function quitarItem(index: number) {
    setPedido((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleEnviar() {
    if (!mesa || pedido.length === 0 || enviando) return;

    if (sessionStatus !== "active" || !sessionId) {
      mostrarToast("La mesa todavía no está habilitada.");
      return;
    }

    setEnviando(true);
    try {
      const items = pedido.map((item) => {
        const modificadores: string[] = [];
        if (item.modificadores) {
          for (const g of item.modificadores) {
            for (const o of g.opciones) {
              const txt =
                o.precio > 0 ? `${o.nombre} (+$${o.precio})` : o.nombre;
              modificadores.push(txt);
            }
          }
        }
        if (item.notas) modificadores.push(item.notas);

        const precioUnitario = Math.round(item.precio / item.cantidad);

        return {
          nombre: item.cafe.nombre,
          modificadores,
          precio: precioUnitario,
          cantidad: item.cantidad,
        };
      });

      const { data, error } = await supabase.rpc("crear_pedido_mesa", {
        p_session_id: sessionId,
        p_items: items,
        p_total: totalPedido,
        p_client_request_id: getClientRequestId(),
      });

      if (error) throw error;

      const created = (data ?? {}) as { id?: string | number };

      setPedido([]);
      setShowPedido(false);
      setPedidoId(created.id ?? null);
      setPedidoEstado("pendiente");
      if (created.id !== undefined && created.id !== null) {
        localStorage.setItem(storageKey, String(created.id));
      }
      clientRequestIdRef.current = null;
      setEnviado(true);
      setTimeout(() => setEnviado(false), 2500);
      mostrarToast("Pedido enviado");
    } catch (err) {
      console.error("Error al enviar pedido:", err);
      // Conservar clientRequestIdRef para que un retry no duplique el pedido.
      alert("Error al enviar el pedido. Intentá de nuevo.");
      void checkTableStatus();
    } finally {
      setEnviando(false);
    }
  }

  function reiniciarMesa() {
    setPedidoId(null);
    setPedidoEstado(null);
    localStorage.removeItem(storageKey);
  }

  async function llamarMozo(tipo: "mozo" | "cuenta") {
    if (!comercioId || !mesa) return;
    const { error } = await supabase.from("llamadas_mozo").insert({
      comercio_id: comercioId,
      numero_mesa: mesa,
      tipo,
    });
    if (error) {
      console.error(error);
      setLlamadaMsg("No se pudo enviar. Intentá de nuevo.");
    } else {
      setLlamadaMsg(
        tipo === "mozo" ? "Avisamos al mozo." : "Pedimos la cuenta.",
      );
      mostrarToast(
        tipo === "mozo" ? "Mozo en camino a la Mesa " + mesa : "Cuenta solicitada para la Mesa " + mesa,
      );
    }
    setTimeout(() => setLlamadaMsg(null), 3000);
  }

  /* ── Búsqueda y filtrado ─────────────────────────────── */
  const [searchQuery, setSearchQuery] = useState("");
  const [categoriaActiva, setCategoriaActiva] = useState<string | null>(null);
  const categoriaEfectiva =
    categoriaActiva && categorias.includes(categoriaActiva)
      ? categoriaActiva
      : (categorias[0] ?? null);

  const productosFiltrados = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return productos.filter((p: MenuItem) => {
      const coincideCategoria =
        !categoriaEfectiva || p.categoria === categoriaEfectiva;
      const coincideBusqueda = p.nombre.toLowerCase().includes(q);
      return coincideCategoria && coincideBusqueda;
    });
  }, [searchQuery, productos, categoriaEfectiva]);

  /* ── Pantalla de seguimiento ─────────────────────────── */
  if (
    pedidoId &&
    verSeguimiento &&
    pedidoEstado !== "entregado" &&
    pedidoEstado !== "cancelado"
  ) {
    const idxActual = Math.max(
      0,
      PASOS.findIndex((p) => p.estado === pedidoEstado),
    );
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#FAF9F6",
          maxWidth: 390,
          margin: "0 auto",
          width: "100%",
          padding: "0 16px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div style={{ paddingTop: 24 }}>
          <button
            onClick={() => setVerSeguimiento(false)}
            style={{
              background: "transparent",
              border: "none",
              color: "#6B7280",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
              padding: "8px 0",
            }}
          >
            ← Volver al menú
          </button>
        </div>
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
          }}
        >
          <p
            style={{
              textAlign: "center",
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "#6B7280",
              marginBottom: 8,
            }}
          >
            Mesa {numero_mesa}
          </p>
          <div
            style={{ textAlign: "center", marginBottom: 36 }}
          >
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: "50%",
                background: "#1B4332",
                color: "#FFFFFF",
                fontSize: 26,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                margin: "0 auto 18px",
                boxShadow: "0 4px 12px rgba(27,67,50,0.3)",
              }}
            >
              {PASOS[idxActual].icono}
            </div>
            <h1
              style={{
                fontSize: 24,
                fontWeight: 700,
                color: "#1F2937",
                margin: 0,
                letterSpacing: "-0.02em",
              }}
            >
              {PASOS[idxActual].label}
            </h1>
            <p
              style={{
                fontSize: 14,
                color: "#6B7280",
                margin: "8px 0 0",
                lineHeight: 1.5,
              }}
            >
              {pedidoEstado === "pendiente"
                ? "Recibimos tu pedido. Pronto empezamos a prepararlo."
                : "Estamos preparando tu pedido. Te avisamos cuando esté listo."}
            </p>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              marginBottom: 40,
            }}
          >
            {PASOS.map((paso, i) => {
              const completado = i < idxActual;
              const activo = i === idxActual;
              return (
                <div
                  key={paso.estado}
                  style={{
                    flex: 1,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      width: "100%",
                    }}
                  >
                    {i > 0 && (
                      <div
                        style={{
                          height: 2,
                          flex: 1,
                          background:
                            i <= idxActual
                              ? "#1B4332"
                              : "#E5E7EB",
                        }}
                      />
                    )}
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: "50%",
                        background: completado
                          ? "#1B4332"
                          : activo
                            ? "#1B4332"
                            : "#FFFFFF",
                        color:
                          activo || completado
                            ? "#FFFFFF"
                            : "#6B7280",
                        border: activo
                          ? `2px solid #C1ECD4`
                          : completado
                            ? "none"
                            : `1px solid #E5E7EB`,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 13,
                      }}
                    >
                      {completado ? (
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : (
                        paso.icono
                      )}
                    </div>
                    {i < PASOS.length - 1 && (
                      <div
                        style={{
                          height: 2,
                          flex: 1,
                          background:
                            i < idxActual
                              ? "#1B4332"
                              : "#E5E7EB",
                        }}
                      />
                    )}
                  </div>
                  <span
                    style={{
                      marginTop: 8,
                      fontSize: 11,
                      fontWeight: activo || completado ? 700 : 500,
                      color:
                        activo || completado
                          ? "#1F2937"
                          : "#6B7280",
                    }}
                  >
                    {paso.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  if (pedidoId && pedidoEstado === "cancelado") {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#FAF9F6",
          maxWidth: 390,
          margin: "0 auto",
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "0 16px",
        }}
      >
        <div style={{ textAlign: "center" }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: "50%",
              background: "#FEF2F2",
              color: "#BA1A1A",
              fontSize: 24,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              margin: "0 auto 16px",
            }}
          >
            X
          </div>
          <h1
            style={{
              fontSize: 22,
              fontWeight: 700,
              color: "#1F2937",
              margin: 0,
            }}
          >
            Pedido cancelado
          </h1>
          <p
            style={{
              fontSize: 14,
              color: "#6B7280",
              margin: "8px 0 0",
            }}
          >
            Tu pedido de la mesa {numero_mesa} fue cancelado.
          </p>
        </div>
      </div>
    );
  }

  /* ── Menú principal (diseño Stitch AI) ───────────────── */
  return (
    <div
      className="min-h-[884px] w-full max-w-[390px] mx-auto bg-light-surface relative flex flex-col"
      data-stitch-vh="min-h-[884px]===min-h-screen"
    >
      <section
        aria-live="polite"
        data-request-id={activationRequestId ?? undefined}
        style={{
          margin: "12px 16px 0",
          padding: "12px 14px",
          borderRadius: 12,
          border: "1px solid #D1D5DB",
          background: sessionStatus === "active" ? "#ECFDF5" : "#FFFBEB",
          color: "#1F2937",
          fontSize: 14,
          lineHeight: 1.4,
        }}
      >
        {sessionStatus === "checking" && <p>Comprobando si la mesa está habilitada...</p>}
        {sessionStatus === "waiting" && (
          <p>
            Mesa {mesa ?? numero_mesa} · esperando que el personal habilite la mesa.
            Podés ver el menú; podrás pedir cuando esté habilitada.
          </p>
        )}
        {sessionStatus === "active" && (
          <p>Mesa {mesa ?? numero_mesa} · habilitada. Ya puede enviar su pedido.</p>
        )}
        {sessionStatus === "rejected" && (
          <>
            <p>El personal no habilitó la mesa. Consulte al mozo.</p>
            <button type="button" onClick={requestActivation}>
              Solicitar nuevamente
            </button>
          </>
        )}
        {(sessionStatus === "inactive" || sessionStatus === "closed") && (
          <>
            <p>Mesa {mesa ?? numero_mesa} · esperando habilitación.</p>
            <button type="button" onClick={requestActivation}>Solicitar habilitación</button>
          </>
        )}
      </section>

      {pedidoId && sessionStatus === "active" && pedido.length === 0 && (
        <section
          style={{
            margin: "8px 16px 0",
            padding: "10px 14px",
            borderRadius: 12,
            border: "1px solid #D1D5DB",
            background: "#FFFFFF",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.4, color: "#4B5563" }}>
            Pedido enviado. Podés pedir algo más; saldrá marcado como <strong>ADICIONAL</strong>.
          </p>
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            style={{
              border: "1px solid #1B4332",
              borderRadius: 10,
              padding: "8px 10px",
              background: "#1B4332",
              color: "#FFFFFF",
              whiteSpace: "nowrap",
              cursor: "pointer",
            }}
          >
            Agregar algo más
          </button>
        </section>
      )}

      {/* 1. Sticky Top Header */}
      <header className="sticky top-0 z-30 bg-light-surface px-page-margin py-gutter-sm flex items-center justify-between gap-gutter-sm">
        <div className="w-10 h-10 rounded-full bg-forest-green text-light-on-primary flex items-center justify-center shrink-0 shadow-sm" aria-label="Comandera Digital">
          <svg
            className="w-5 h-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M17 8h1a4 4 0 1 1 0 8h-1"></path>
            <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"></path>
            <line x1="6" x2="6" y1="2" y2="4"></line>
            <line x1="10" x2="10" y1="2" y2="4"></line>
            <line x1="14" x2="14" y1="2" y2="4"></line>
          </svg>
        </div>

        <div className="flex items-center gap-gutter-sm">
          <button
            data-component-id="button-with-icon-amber"
            data-component-type="button"
            data-component-variant="with-icon"
            type="button"
            onClick={() => llamarMozo("mozo")}
            className="inline-flex items-center gap-gutter-xs rounded-full bg-amber-accent text-charcoal px-gutter-md py-gutter-sm font-label text-label-md whitespace-nowrap shadow-sm transition-transform duration-state-change ease-state-change active:scale-95"
          >
            <span className="material-symbols-outlined text-title-sm leading-none" aria-hidden="true">
              notifications
            </span>
            <span data-design-text-token="label-md">Llamar mozo</span>
          </button>

          <button
            data-component-id="button-with-icon-blue"
            data-component-type="button"
            data-component-variant="with-icon"
            type="button"
            onClick={() => llamarMozo("cuenta")}
            className="inline-flex items-center gap-gutter-xs rounded-full bg-blue-accent text-light-on-tertiary px-gutter-md py-gutter-sm font-label text-label-md whitespace-nowrap shadow-sm transition-transform duration-state-change ease-state-change active:scale-95"
          >
            <span className="material-symbols-outlined text-title-sm leading-none" aria-hidden="true">
              receipt_long
            </span>
            <span data-design-text-token="label-md">Pedir cuenta</span>
          </button>
        </div>
      </header>

      {/* Main Scrollable Content */}
      <main className="flex-1 px-page-margin pt-gutter-xs pb-[156px] flex flex-col gap-gutter-md">
        {/* 2. Table Identification & Search */}
        <section className="flex flex-col gap-gutter-sm" aria-label="Identificación de mesa y búsqueda">
          <h1
            data-design-text-token="display-lg-mobile"
            className="font-headline text-display-lg-mobile text-light-on-surface"
          >
            Mesa {mesa}
          </h1>

          <form
            data-component-id="searchbar-standard"
            data-component-type="searchbar"
            data-component-variant="standard"
            role="search"
            onSubmit={(e) => e.preventDefault()}
            className="w-full flex items-center gap-gutter-sm rounded-full bg-light-surface-container-low px-gutter-lg py-gutter-sm border border-transparent focus-within:border-forest-green focus-within:bg-light-surface-container-lowest transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-title-md text-light-on-surface-variant leading-none" aria-hidden="true">
              search
            </span>
            <input
              id="search-input"
              type="search"
              aria-label="Buscador de productos"
              placeholder="Buscador de productos"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-transparent border-0 p-0 font-body text-body-md text-light-on-surface placeholder:text-light-on-surface-variant focus:ring-0"
            />
          </form>
        </section>

        {/* 3. Horizontal Category Filter Chips */}
        <nav aria-label="Categorías del menú" className="-mx-page-margin px-page-margin overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-gutter-sm w-max">
            {categorias.map((cat: string) => {
              const activa = categoriaEfectiva === cat;
              return (
                <button
                  key={cat}
                  data-component-id={activa ? "chip-action" : "chip-action-inactive"}
                  data-component-type="chip"
                  data-component-variant="filter"
                  aria-pressed={activa}
                  type="button"
                  onClick={() => setCategoriaActiva(cat)}
                  className={`category-chip inline-flex items-center justify-center rounded-full px-gutter-md py-gutter-sm font-label text-label-md whitespace-nowrap transition-colors duration-state-change ease-state-change ${
                    activa
                      ? "bg-forest-green text-light-on-primary"
                      : "bg-light-surface-container-lowest text-light-on-surface border border-light-outline-variant"
                  }`}
                >
                  <span data-design-text-token="label-md">
                    {etiquetaDe(cat)}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* 4. 2-Column Product Grid */}
        <section aria-label="Productos destacados">
          <div id="product-grid" className="grid grid-cols-2 gap-gutter-md items-stretch">
            {productosFiltrados.map((producto) => (
              <article
                key={producto.id}
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                data-name={producto.nombre.toLowerCase()}
                className="product-card flex flex-col bg-light-surface-container-lowest rounded-md overflow-hidden shadow-[0_4px_16px_rgba(31,41,55,0.06)] h-full"
              >
                <div className="relative aspect-square w-full overflow-hidden">
                  {producto.imagen_url ? (
                    <img
                      src={optimizedImageUrl(producto.imagen_url, {
                        width: 400,
                        height: 400,
                      })}
                      srcSet={optimizedImageSrcSet(producto.imagen_url, [400, 800])}
                      sizes="(max-width: 390px) calc(50vw - 24px), 180px"
                      alt={producto.nombre}
                      width={400}
                      height={400}
                      loading="lazy"
                      decoding="async"
                      data-original-src={producto.imagen_url}
                      onError={restoreOriginalImage}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full bg-light-surface-container-low flex items-center justify-center">
                      <svg className="w-12 h-12 text-light-on-surface-variant" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M17 8h1a4 4 0 1 1 0 8h-1" />
                        <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
                      </svg>
                    </div>
                  )}
                  <button
                    data-component-id="button-icon"
                    data-component-type="button"
                    data-component-variant="icon"
                    type="button"
                    aria-label={`Agregar ${producto.nombre} al pedido`}
                    onClick={() => setSelectedCafe(producto)}
                    className="absolute bottom-gutter-sm right-gutter-sm w-8 h-8 rounded-full bg-forest-green text-light-on-primary inline-flex items-center justify-center shadow-md transition-transform duration-state-change ease-state-change active:scale-90"
                  >
                    <span className="material-symbols-outlined text-title-md leading-none" aria-hidden="true">
                      add
                    </span>
                  </button>
                </div>
                <div className="p-gutter-sm flex flex-col gap-gutter-xs flex-1">
                  <h2
                    data-design-text-token="title-sm"
                    className="font-title text-title-sm text-light-on-surface leading-tight"
                  >
                    {producto.nombre}
                  </h2>
                  <p
                    data-design-text-token="title-sm"
                    className="font-title text-title-sm text-light-on-surface tabular-nums leading-tight"
                  >
                    {formatARS(producto.precio)}
                  </p>
                  <p
                    data-design-text-token="body-sm"
                    className="font-body text-body-sm text-light-on-surface-variant text-pretty"
                  >
                    {producto.descripcion}
                  </p>
                </div>
              </article>
            ))}
            {productosFiltrados.length === 0 && !cargandoMenu && !errorMenu && (
              <div className="col-span-2 flex flex-col items-center justify-center py-gutter-xl text-center">
                <div className="w-12 h-12 rounded-full bg-light-surface-container-low flex items-center justify-center mb-gutter-md">
                  <svg className="w-6 h-6 text-light-on-surface-variant" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" />
                    <path d="M7 2v20" />
                    <path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" />
                  </svg>
                </div>
                <p className="font-label text-label-sm text-light-on-surface-variant">
                  No se encontraron productos
                </p>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* 5. Floating AI Barista Button */}
      <div className="fixed bottom-20 right-page-margin z-40 flex items-center gap-gutter-sm pointer-events-none">
        <div className="bg-light-surface-container-lowest text-light-on-surface rounded-full px-gutter-md py-gutter-xs shadow-md border border-light-outline-variant pointer-events-auto">
          <span data-design-text-token="label-md" className="font-label text-label-md whitespace-nowrap">
            Barista IA
          </span>
        </div>
        <button
          type="button"
          aria-label="Consultar al Barista IA"
          onClick={() => setChatAbierto(true)}
          className="pointer-events-auto w-12 h-12 rounded-full bg-forest-green text-golden-cream flex items-center justify-center shadow-lg transition-transform duration-state-change ease-state-change active:scale-95"
        >
          <svg
            className="w-6 h-6"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            ></path>
            <path
              d="M12.5 7.5L13.3 9.7L15.5 10.5L13.3 11.3L12.5 13.5L11.7 11.3L9.5 10.5L11.7 9.7L12.5 7.5Z"
              fill="currentColor"
            ></path>
          </svg>
        </button>
      </div>

      {/* 6. Sticky Bottom Cart Bar */}
      {pedido.length > 0 && (
        <div className="fixed bottom-gutter-md left-0 right-0 z-40 px-page-margin max-w-[390px] mx-auto">
          <div className="w-full rounded-full bg-forest-green text-light-on-primary pl-gutter-lg pr-gutter-sm py-gutter-sm flex items-center justify-between gap-gutter-sm shadow-xl">
            <span
              id="cart-summary"
              data-design-text-token="label-lg"
              className="font-label text-label-lg text-light-on-primary tabular-nums whitespace-nowrap"
            >
              Mi Pedido • {cantidadPedido} {cantidadPedido === 1 ? "item" : "items"} • {formatARS(totalPedido)}
            </span>
            <button
              data-component-id="button-primary"
              data-component-type="button"
              data-component-variant="primary"
              type="button"
              onClick={() => setShowPedido(true)}
              className="inline-flex items-center justify-center rounded-full bg-light-surface-container-lowest text-forest-green px-gutter-lg py-gutter-sm font-title text-title-sm whitespace-nowrap shadow-sm transition-transform duration-state-change ease-state-change active:scale-95"
            >
              <span data-design-text-token="title-sm">Ver Pedido</span>
            </button>
          </div>
        </div>
      )}

      {/* Pedido drawer (lógica antigua) */}
      {showPedido && (
        <>
          <div
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(28,25,23,0.35)",
              zIndex: 900,
            }}
            onClick={() => setShowPedido(false)}
          >
            <div
              style={{
                position: "absolute",
                bottom: 76,
                left: "50%",
                transform: "translateX(-50%)",
                maxWidth: 448,
                width: "calc(100% - 24px)",
                background: "#FAF9F6",
                borderRadius: 20,
                boxShadow: "0 20px 40px rgba(0,0,0,0.15)",
                maxHeight: "56vh",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  padding: "16px 18px 12px",
                  borderBottom: "1px solid #E5E7EB",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <h3
                  style={{
                    fontSize: 17,
                    fontWeight: 700,
                    color: "#1F2937",
                    margin: 0,
                  }}
                >
                  Tu pedido
                </h3>
                <button
                  onClick={() => setShowPedido(false)}
                  style={{
                    background: "none",
                    border: "none",
                    fontSize: 14,
                    color: "#6B7280",
                    cursor: "pointer",
                    padding: "4px 6px",
                    borderRadius: 8,
                  }}
                >
                  X
                </button>
              </div>

              <div style={{ overflowY: "auto", padding: "6px 18px" }}>
                {pedido.map((item, i) => (
                  <div
                    key={i}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "10px 0",
                      borderBottom:
                        i < pedido.length - 1
                          ? "1px solid #E5E7EB"
                          : "none",
                    }}
                  >
                    <div
                      style={{
                        flexShrink: 0,
                        width: 44,
                        height: 44,
                        borderRadius: 10,
                        overflow: "hidden",
                        background: "#FFFFFF",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {item.cafe.imagen_url ? (
                        <img
                          src={optimizedImageUrl(item.cafe.imagen_url, {
                            width: 400,
                            height: 400,
                          })}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          data-original-src={item.cafe.imagen_url}
                          onError={restoreOriginalImage}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      ) : (
                        <svg
                          width="20"
                          height="20"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M17 8h1a4 4 0 0 1 0 8h-1" />
                          <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
                        </svg>
                      )}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <p
                          style={{
                            fontSize: 14,
                            fontWeight: 600,
                            color: "#1F2937",
                            margin: 0,
                          }}
                        >
                          {item.cafe.nombre}
                        </p>
                        <p
                          style={{
                            fontSize: 14,
                            fontWeight: 600,
                            color: "#1F2937",
                            margin: 0,
                            whiteSpace: "nowrap",
                          }}
                        >
                          {formatARS(item.precio)}
                        </p>
                      </div>
                      {item.modificadores &&
                        item.modificadores.length > 0 && (
                          <p
                            style={{
                              fontSize: 11,
                              color: "#6B7280",
                              margin: "2px 0 0",
                            }}
                          >
                            {item.modificadores
                              .flatMap((g) => g.opciones.map((o) => o.nombre))
                              .join(" · ")}
                          </p>
                        )}
                      {item.notas && (
                        <p
                          style={{
                            fontSize: 11,
                            color: "#6B7280",
                            margin: 0,
                            fontStyle: "italic",
                          }}
                        >
                          "{item.notas}"
                        </p>
                      )}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <button
                        onClick={() => cambiarCantidad(i, -1)}
                        style={{
                          width: 26,
                          height: 26,
                          borderRadius: 8,
                          border: "1px solid #E5E7EB",
                          background: "#FFFFFF",
                          cursor: "pointer",
                          fontSize: 14,
                          color: "#6B7280",
                        }}
                      >
                        −
                      </button>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          color: "#1F2937",
                          minWidth: 16,
                          textAlign: "center",
                        }}
                      >
                        {item.cantidad}
                      </span>
                      <button
                        onClick={() => cambiarCantidad(i, 1)}
                        style={{
                          width: 26,
                          height: 26,
                          borderRadius: 8,
                          border: "1px solid #E5E7EB",
                          background: "#FFFFFF",
                          cursor: "pointer",
                          fontSize: 14,
                          color: "#6B7280",
                        }}
                      >
                        +
                      </button>
                      <button
                        onClick={() => quitarItem(i)}
                        style={{
                          background: "none",
                          border: "none",
                          cursor: "pointer",
                          fontSize: 13,
                          color: "#6B7280",
                          padding: "4px",
                        }}
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                          <path d="M10 11v6" />
                          <path d="M14 11v6" />
                          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                        </svg>
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div
                style={{
                  padding: "16px 18px",
                  borderTop: "1px solid #E5E7EB",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 16,
                    fontWeight: 700,
                    color: "#1F2937",
                  }}
                >
                  <span>Total</span>
                  <span>{formatARS(totalPedido)}</span>
                </div>
                <button
                  onClick={handleEnviar}
                  disabled={
                    enviando ||
                    sessionStatus !== "active" ||
                    !sessionId ||
                    pedido.length === 0
                  }
                  style={{
                    background: enviado ? "#16A34A" : "#1B4332",
                    color: "#FFFFFF",
                    border: "none",
                    borderRadius: 12,
                    padding: "11px 20px",
                    fontSize: 14,
                    fontWeight: 600,
                    cursor: enviando ? "not-allowed" : "pointer",
                    opacity: enviando ? 0.7 : 1,
                  }}
                >
                  {enviado ? "¡Enviado!" : enviando ? "Enviando..." : "Enviar pedido"}
                </button>
                {!enviado && (
                  <button
                    onClick={reiniciarMesa}
                    style={{
                      background: "transparent",
                      color: "#BA1A1A",
                      border: "1px solid #BA1A1A",
                      borderRadius: 12,
                      padding: "9px 20px",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Cancelar pedido
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Pantalla entregado */}
      {pedidoId && pedidoEstado === "entregado" && (
        <>
          <div
            style={{
              marginInline: 16,
              borderRadius: 16,
              border: "1px solid #BFE9D0",
              background: "#F0FDF4",
              padding: "14px 16px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div>
              <p
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  color: "#166534",
                  margin: 0,
                }}
              >
                Tu pedido fue entregado
              </p>
              <p style={{ fontSize: 12, color: "#15803D", margin: "2px 0 0" }}>
                ¡Que lo disfrutes! ¿Pedimos algo más?
              </p>
            </div>
            <button
              onClick={reiniciarMesa}
              style={{
                background: "#16A34A",
                color: "#FFFFFF",
                border: "none",
                borderRadius: 12,
                padding: "9px 14px",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Nuevo pedido
            </button>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button
              onClick={() => llamarMozo("mozo")}
              style={{
                flex: 1,
                padding: "12px 10px",
                borderRadius: 14,
                border: "none",
                background: "linear-gradient(135deg, #B45309, #92400E)",
                color: "#fff",
                fontWeight: 700,
                fontSize: 14,
                cursor: "pointer",
                boxShadow: "0 4px 12px rgba(180,83,9,0.35)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              Llamar al mozo
            </button>
            <button
              onClick={() => llamarMozo("cuenta")}
              style={{
                flex: 1,
                padding: "12px 10px",
                borderRadius: 14,
                border: "2px solid #16A34A",
                background: "#F0FDF4",
                color: "#166534",
                fontWeight: 700,
                fontSize: 14,
                cursor: "pointer",
                boxShadow: "0 4px 12px rgba(22,163,74,0.2)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              Pedir la cuenta
            </button>
          </div>
          {llamadaMsg && (
            <p
              style={{
                marginTop: 8,
                fontSize: 13,
                color: "#166534",
                textAlign: "center",
              }}
            >
              {llamadaMsg}
            </p>
          )}
        </>
      )}

      {/* Error / carga */}
      {errorMenu ? (
        <div style={{ padding: "80px 32px", textAlign: "center" }}>
          <div
            style={{
              width: 72,
              height: 72,
              borderRadius: "50%",
              background: "#FFFFFF",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 30,
              margin: "0 auto 16px",
            }}
          >
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="10" />
              <path d="M8 15s1.5-2 4-2 4 2 4 2" />
              <line x1="9" y1="9" x2="9.01" y2="9" />
              <line x1="15" y1="9" x2="15.01" y2="9" />
            </svg>
          </div>
          <h3
            style={{
              fontSize: 17,
              color: "#1F2937",
              margin: "0 0 6px",
            }}
          >
            No pudimos cargar el menú
          </h3>
          <p
            style={{
              fontSize: 14,
              color: "#6B7280",
              margin: "0 auto 20px",
              maxWidth: 280,
            }}
          >
            {errorMenu}
          </p>
          <button
            onClick={() => window.location.reload()}
            style={{
              background: "#1B4332",
              color: "#FFFFFF",
              border: "none",
              borderRadius: 12,
              padding: "10px 22px",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reintentar
          </button>
        </div>
      ) : cargandoMenu ? (
        <div style={{ padding: "16px 16px 0" }} aria-hidden>
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              style={{
                display: "flex",
                gap: 12,
                padding: 10,
                marginBottom: 12,
              }}
            >
              <div
                style={{ width: 72, height: 72, background: "#E5E7EB", borderRadius: 12, flexShrink: 0 }}
              />
              <div style={{ flex: 1, paddingTop: 4 }}>
                <div style={{ height: 16, width: "70%", background: "#E5E7EB", borderRadius: 4 }} />
                <div style={{ height: 11, width: "92%", background: "#E5E7EB", borderRadius: 4, marginTop: 10 }} />
                <div style={{ height: 11, width: "48%", background: "#E5E7EB", borderRadius: 4, marginTop: 8 }} />
              </div>
            </div>
          ))}
        </div>
      ) : productos.length === 0 ? (
        <div style={{ padding: "80px 32px", textAlign: "center" }}>
          <div
            style={{
              width: 72,
              height: 72,
              borderRadius: "50%",
              background: "#FFFFFF",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 30,
              margin: "0 auto 16px",
            }}
          >
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" />
              <path d="M7 2v20" />
              <path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" />
            </svg>
          </div>
          <h3
            style={{
              fontSize: 17,
              color: "#1F2937",
              margin: "0 0 6px",
            }}
          >
            Menú vacío
          </h3>
          <p
            style={{
              fontSize: 14,
              color: "#6B7280",
              margin: 0,
              maxWidth: 260,
              marginInline: "auto",
            }}
          >
            Todavía no hay productos publicados. Preguntale a tu mozo.
          </p>
        </div>
      ) : null}

      {/* Toast */}
      <div
        id="toast"
        className={`fixed top-16 left-1/2 -translate-x-1/2 z-50 bg-charcoal text-light-on-primary px-gutter-lg py-gutter-sm rounded-full shadow-lg transition-opacity duration-surface-enter ${
          toastVisible ? "opacity-100" : "opacity-0"
        } pointer-events-none`}
      >
        <span id="toast-text" data-design-text-token="label-md" className="font-label text-label-md whitespace-nowrap">
          {toastMensaje}
        </span>
      </div>

      {selectedCafe && (
        <ProductModal
          cafe={selectedCafe}
          onAdd={handleAdd}
          onClose={() => setSelectedCafe(null)}
        />
      )}

      {chatAbierto && (
        <ChatBarista items={productos} onClose={() => setChatAbierto(false)} />
      )}
    </div>
  );
}
