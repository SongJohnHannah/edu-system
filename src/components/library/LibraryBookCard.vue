<template>
  <section class="library-book-editor" :aria-labelledby="headingId">
    <div class="library-book-context">
      <h3 :id="headingId">图书资料</h3>
      <span v-if="status">{{ status }}</span>
    </div>
    <slot />
  </section>
</template>

<script setup>
defineProps({ headingId: { type: String, required: true }, status: { type: String, default: '' } })
</script>
