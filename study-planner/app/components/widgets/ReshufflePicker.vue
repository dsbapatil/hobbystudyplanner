<script setup lang="ts">
import type { ReshuffleOption } from '#shared/types/planner'

const { t } = useI18n()
const { snapshot, surface, applyReshuffle, dispatch } = usePlanner()
const { tt, formatDate } = useUiText()

const options = computed(() => surface.value?.activePayload?.reshuffleOptions ?? [])
const recommended = computed(() => options.value.find((o) => o.strategy === 'fill_next') ?? options.value[0] ?? null)
const others = computed(() => options.value.filter((o) => o.id !== recommended.value?.id))

const showOthers = ref(false)
const showMoves = ref<Record<string, boolean>>({})
const applying = ref<string | null>(null)

watch(options, () => {
  showOthers.value = false
  showMoves.value = {}
})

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

    <article
      v-if="recommended"
      class="space-y-2 rounded-2xl border-2 border-indigo-300 bg-indigo-50/40 p-3.5 dark:border-indigo-700 dark:bg-indigo-950/30"
    >
      <div class="flex items-center justify-between gap-2">
        <h3 class="font-bold">{{ tt(recommended.title) }}</h3>
        <span class="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-bold text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-200">
          {{ t('ui.reshuffle.recommended') }}
        </span>
      </div>
      <p class="text-sm text-slate-600 dark:text-slate-300">{{ tt(recommended.description) }}</p>
      <p v-if="recommended.unplacedItemIds.length > 0" class="text-xs font-medium text-amber-700 dark:text-amber-300">
        {{ t('ui.reshuffle.unplaced', { count: recommended.unplacedItemIds.length }) }}
      </p>

      <div v-if="recommended.moves.length > 0">
        <button
          class="text-xs font-semibold text-indigo-600 underline-offset-2 hover:underline dark:text-indigo-300"
          type="button"
          @click="showMoves[recommended.id] = !showMoves[recommended.id]"
        >
          {{ showMoves[recommended.id] ? t('ui.reshuffle.hideDetails') : t('ui.reshuffle.showDetails', { count: recommended.moves.length }) }}
        </button>
        <ul v-if="showMoves[recommended.id]" class="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
          <li v-for="m in recommended.moves.slice(0, 6)" :key="m.itemId" class="truncate">
            {{ itemName(m.itemId) }} →
            {{ m.newStatus === 'spillover' ? t('ui.reshuffle.parked') : m.newDate ? formatDate(m.newDate) : '' }}
          </li>
          <li v-if="recommended.moves.length > 6">{{ t('ui.reshuffle.more', { count: recommended.moves.length - 6 }) }}</li>
        </ul>
      </div>

      <button class="btn btn-primary mt-2 w-full" :disabled="applying !== null" @click="apply(recommended)">
        {{ t('ui.reshuffle.apply') }}
      </button>
    </article>

    <div v-if="others.length > 0" class="space-y-2">
      <button class="btn btn-soft w-full text-sm" type="button" @click="showOthers = !showOthers">
        {{ showOthers ? t('ui.reshuffle.hideOthers') : t('ui.reshuffle.otherOptions', { count: others.length }) }}
      </button>

      <div v-if="showOthers" class="space-y-2">
        <article v-for="o in others" :key="o.id" class="space-y-2 rounded-2xl border-2 border-slate-200 p-3 dark:border-slate-600">
          <h3 class="font-bold">{{ tt(o.title) }}</h3>
          <p class="text-sm text-slate-600 dark:text-slate-300">{{ tt(o.description) }}</p>
          <p v-if="o.unplacedItemIds.length > 0" class="text-xs font-medium text-amber-700 dark:text-amber-300">
            {{ t('ui.reshuffle.unplaced', { count: o.unplacedItemIds.length }) }}
          </p>
          <div v-if="o.moves.length > 0">
            <button
              class="text-xs font-semibold text-indigo-600 underline-offset-2 hover:underline dark:text-indigo-300"
              type="button"
              @click="showMoves[o.id] = !showMoves[o.id]"
            >
              {{ showMoves[o.id] ? t('ui.reshuffle.hideDetails') : t('ui.reshuffle.showDetails', { count: o.moves.length }) }}
            </button>
            <ul v-if="showMoves[o.id]" class="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
              <li v-for="m in o.moves.slice(0, 6)" :key="m.itemId" class="truncate">
                {{ itemName(m.itemId) }} →
                {{ m.newStatus === 'spillover' ? t('ui.reshuffle.parked') : m.newDate ? formatDate(m.newDate) : '' }}
              </li>
              <li v-if="o.moves.length > 6">{{ t('ui.reshuffle.more', { count: o.moves.length - 6 }) }}</li>
            </ul>
          </div>
          <button class="btn btn-soft w-full" :disabled="applying !== null" @click="apply(o)">{{ t('ui.reshuffle.apply') }}</button>
        </article>
      </div>
    </div>

    <button class="btn btn-soft w-full" @click="dispatch({ source: 'human', type: 'reshuffle_dismissed' })">{{ t('ui.reshuffle.dismiss') }}</button>
  </section>
</template>
