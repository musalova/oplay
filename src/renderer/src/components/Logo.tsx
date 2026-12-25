// Logo OPLAY trasparente aggiornato (logo/oplay-trasparente.svg, render in
// src/renderer/public/logo-trasparente.png): niente disco scuro in UI, dove
// il fondo dell'app fa già da contrasto. Icone launcher/installer restano
// sul disco scuro per leggibilità a piccole dimensioni (make-icon.mjs).
export default function Logo({ size = 26 }: { size?: number }) {
  return (
    <img
      src="./logo-trasparente.png"
      width={size}
      height={size}
      alt="OPLAY"
      draggable={false}
      style={{ display: 'block', flexShrink: 0 }}
    />
  );
}
