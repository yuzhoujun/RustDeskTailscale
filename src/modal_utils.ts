export function bindBackdropClose(
  backdrop: HTMLElement | null | undefined,
  onClose: () => void
) {
  if (!backdrop) return;
  let downOnBackdrop = false;
  backdrop.addEventListener("pointerdown", (e) => {
    downOnBackdrop = e.target === backdrop;
  });
  backdrop.addEventListener("click", (e) => {
    if (downOnBackdrop && e.target === backdrop) {
      onClose();
    }
    downOnBackdrop = false;
  });
}
