<template>
  <div class="library-page">
    <header class="library-header">
      <img class="library-illustration" src="/brand/library-hall.webp" alt="" fetchpriority="high" />
      <div class="library-header-inner">
        <div class="library-topbar">
          <BrandLogo />
          <RouterLink to="/" class="library-back"><span aria-hidden="true">←</span> 返回教务系统</RouterLink>
        </div>
        <div class="library-heading-row">
          <h1>图书馆</h1>
          <img class="library-mascot" src="/brand/waving-bear.png" alt="嘉言思听小熊" />
        </div>
        <nav class="library-nav" aria-label="图书馆导航">
          <RouterLink v-for="item in sections" :key="item.key" :to="`/library/${item.key}`" :data-section="item.key" :aria-current="section === item.key ? 'page' : undefined">
            <span class="library-nav-icon"><NavIcon :name="item.icon" :size="20" /></span><span>{{ item.label }}</span>
          </RouterLink>
        </nav>
      </div>
    </header>
    <div class="library-body">
      <LibraryBookForm v-if="section === 'borrow'" :key="section" borrow />
      <LibraryRecords v-else-if="section === 'return' || section === 'records'" :key="section" :returning="section === 'return'" />
      <LibraryCatalog v-else />
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import BrandLogo from '../components/BrandLogo.vue'
import NavIcon from '../components/NavIcon.vue'
import LibraryBookForm from '../components/library/LibraryBookForm.vue'
import LibraryRecords from '../components/library/LibraryRecords.vue'
import LibraryCatalog from '../components/library/LibraryCatalog.vue'
import '../components/library/library.css'

const route = useRoute()
const sections = [
  { key: 'borrow', label: '借书', icon: 'library-borrow' },
  { key: 'return', label: '还书', icon: 'library-return' },
  { key: 'records', label: '记录', icon: 'library-records' },
  { key: 'catalog', label: '书库', icon: 'library-catalog' }
]
const section = computed(() => route.params.section || 'borrow')
</script>
