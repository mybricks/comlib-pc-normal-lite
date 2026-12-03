<script setup lang="ts">
import { ref } from 'vue'
const count = ref(0)
</script>

<template>
  <button @click="count++">点击次数：{{ count }}</button>
</template>

<style scoped>
button { padding: 8px 16px; border: 0; border-radius: 6px; background: #42b883; color: white; cursor: pointer; }
</style>
