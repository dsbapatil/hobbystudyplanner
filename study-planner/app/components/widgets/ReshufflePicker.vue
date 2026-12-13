<script setup lang="ts">
import type { ReshuffleOption } from '#shared/types/planner'

const { t } = useI18n()
const { snapshot, surface, applyReshuffle, dispatch } = usePlanner()
const { tt, formatDate } = useUiText()

const options = computed(() => surface.value?.activePayload?.reshuffleOptions ?? [])
const applying = ref<string | null>(null)

function itemName(id: number) {
  return snapshot.value?.items.find((i) => i.id === id)?.topicOrSection ?? `#${id}`
}

async function apply(option: ReshuffleOption) {
  applying.value = option.id
  await applyReshuffle(option)
  applying.value = null
}
</script>

<template>
  <section class="card space-y-3">
    <h2 class="text-lg font-bold">{{ t('ui.reshuffle.title') }}</h2>
    <p v-if="options.length === 0" class="text-sm text-slate-500">{{ t('ui.reshuffle.none') }}</p>

    <article v-for="o in options" :key="o.id" class="rounded-2xl border-2 border-slate-200 p-3 dark:border-slate-600">
      <h3 class="font-bold">{{ tt(o.title) }}</h3>
      <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">{{ tt(o.description) }}</p>
      <ul class="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
        <li v-for="m in o.moves.slice(0, 5)" :key="m.itemId" class="truncate">
          {{ itemName(m.itemId) }} →
          {{ m.newStatus === 'spillover' ? t('ui.reshuffle.parked') : m.newDate ? formatDate(m.newDate) : '' }}
        </li>
        <li v-if="o.moves.length > 5">{{ t('ui.reshuffle.more', { count: o.moves.length - 5 }) }}</li>
        <li v-if="o.unplacedItemIds.length > 0" class="font-medium text-amber-700 dark:text-amber-300">
          {{ t('ui.reshuffle.unplaced', { count: o.unplacedItemIds.length }) }}
        </li>
      </ul>
      <button class="btn btn-primary mt-3 w-full" :disabled="applying !== null" @click="apply(o)">{{ t('ui.reshuffle.apply') }}</button>
    </article>

    <button class="btn btn-soft w-full" @click="dispatch({ source: 'human', type: 'reshuffle_dismissed' })">{{ t('ui.reshuffle.dismiss') }}</button>
  </section>
</template>
