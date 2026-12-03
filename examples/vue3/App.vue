<script setup lang="ts">
import { ref } from 'vue'
import Counter from './Counter.vue'
const title = ref('Vue 3 渲染示例')
</script>

<template>
  <main class="page">
    <h1>{{ title }}</h1>
    <Counter />
  </main>
</template>

<style scoped>
.page { padding: 24px; font-family: sans-serif; }
h1 { color: #35495e; }
</style>
