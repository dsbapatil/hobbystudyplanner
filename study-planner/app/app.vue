<script setup lang="ts">
const { t, locale } = useI18n()
useHead({ title: () => t('ui.appName'), htmlAttrs: { lang: () => locale.value } })
</script>

<template>
  <div>
    <NuxtRouteAnnouncer />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </div>
</template>

<style>
.toast-enter-active, .toast-leave-active { transition: all 0.25s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, -12px); }
.levi-pop-enter-active, .levi-pop-leave-active { transition: all 0.2s ease; }
.levi-pop-enter-from, .levi-pop-leave-to { opacity: 0; transform: translateY(12px); }
.widget-enter-active, .widget-leave-active { transition: all 0.3s ease; }
.widget-enter-from { opacity: 0; transform: translateY(12px); }
.widget-leave-to { opacity: 0; transform: translateY(-8px); }
.widget-leave-active { position: absolute; width: 100%; }
.widget-move { transition: transform 0.3s ease; }
</style>
