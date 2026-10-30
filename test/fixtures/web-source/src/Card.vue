<!-- Test input: --gap is declared from a registry token in this file's own <style>, so the style site passes. -->
<template>
  <div class="card" :style="{ padding: 'var(--gap)' }"></div>
</template>

<style>
.card {
  --gap: var(--izzy-space-inline-md);
}
</style>
