import { Route, Routes } from "react-router-dom";
import ComanderaDigital from "./componentes/ComanderaDigital";
import ComanderaMesas from "./componentes/ComanderaMesas";

export default function App() {
  return (
    <Routes>
      <Route path="/admin/:comercio_slug" element={<ComanderaMesas />} />
      <Route
        path="/:comercio_slug/mesa/:numero_mesa"
        element={<ComanderaDigital />}
      />
    </Routes>
  );
}
