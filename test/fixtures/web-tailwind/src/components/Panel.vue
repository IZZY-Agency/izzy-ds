<!-- Test input for izzy-ds tests (Plan 4 Task 22): one element's class and :class, and an @apply. Not a real component. -->
<template>
  <section class="rounded-full" :class="{ 'p-px': open }"></section>
</template>

<script setup lang="ts">
defineProps<{ open: boolean }>();
</script>

<style>
.panel {
  @apply border;
}
</style>
