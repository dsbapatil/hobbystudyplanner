<script setup lang="ts">
// Levi's avatar: the supplied illustration, cropped to a circle (the art has a white backdrop).
// `mood` is kept for API compatibility; the same image is shown for every mood. The art includes its own green status dot.
withDefaults(defineProps<{ mood?: 'happy' | 'thinking' }>(), { mood: 'happy' })
</script>

<template>
  <span
    class="val-mascot relative block size-full aspect-square overflow-hidden rounded-full bg-white"
    :class="mood === 'thinking' ? 'val-mascot-thinking' : ''"
  >
    <img
      src="/levi-avatar.webp"
      alt=""
      width="256"
      height="256"
      loading="eager"
      decoding="async"
      draggable="false"
      class="absolute inset-0 h-full w-full scale-[1.06] select-none object-cover"
    >
  </span>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .val-mascot-thinking {
    animation: val-mascot-pulse 1.4s ease-in-out infinite;
  }
}
@keyframes val-mascot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.75; }
}
</style>
