<template>
  <section class="card space-y-4">
    <h1 class="text-xl font-bold">Errors</h1>
    <p class="text-sm text-slate-600">Technical problems on the server, newest first. Kept for about 30 days.</p>
    <AdminRows table="app_errors" empty="No errors." />
  </section>
</template>
