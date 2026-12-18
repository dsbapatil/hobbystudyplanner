<script setup lang="ts">
// 07-pages.md: Profile page = single layout with ProfileCard (+ AgentMemoriesCard when the agent is on).
const { agentEnabled, profile } = usePlanner()
</script>

<template>
  <div class="mx-auto max-w-lg space-y-4">
    <ProfileCard />
    <AgentMemoriesCard v-if="agentEnabled && profile" />
  </div>
</template>
