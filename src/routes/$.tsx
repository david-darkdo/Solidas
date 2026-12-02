// @ts-nocheck
import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/AppShell";
import { ProductCard } from "@/components/ProductCard";
import { publicImageUrl } from "@/components/ImageUploader";
import { ArrowRight, Layers } from "lucide-react";
import { normalizeCategorySlug, slugify } from "@/lib/slug";
import { getCanonicalProductUrl } from "@/lib/product-url";
import { getProductionOrigin } from "@/lib/origin";

type ResolvedHierarchy = {
  type: any;
  category: any;
  subcategory: any;
  family: any;
  products: any[];
  childCategories: any[];
  childSubcategories: any[];
  childFamilies: any[];
  origin: string;
};

const hierarchyQuery = (splat: string, origin: string) =>
  queryOptions({
    queryKey: ["hierarchy", splat],
    queryFn: async (): Promise<ResolvedHierarchy> => {
      const rawParts = splat.split("/").filter(Boolean);
      const parts = rawParts.map((p) => {
        try {
          return decodeURIComponent(p);
        } catch {
          return p;
        }
      });
      if (parts.length === 0 || parts.length > 5) {
        throw notFound();
      }

      // Check if last segment is a product slug (malformed legacy URLs like /doors/exterior-doors/Right door /copper-door)
      if (parts.length >= 3) {
        const lastPartSlug = slugify(parts[parts.length - 1]);
        if (lastPartSlug) {
          const { data: matchedProduct } = await supabase
            .from("products")
            .select("id, slug, name")
            .or(`slug.eq.${lastPartSlug},slug.eq.${parts[parts.length - 1]}`)
            .eq("status", "published")
            .eq("hidden", false)
            .is("deleted_at", null)
            .maybeSingle();

          if (matchedProduct) {
            throw redirect({
              href: getCanonicalProductUrl(matchedProduct, origin),
              statusCode: 301,
            });
          }
        }
      }

      const typeSlug = slugify(parts[0]);
      const categorySlug = parts[1] ? normalizeCategorySlug(parts[1]) : null;
      const slug3 = parts[2] ? slugify(parts[2]) : null;
      const slug4 = parts[3] ? slugify(parts[3]) : null;

      // 1. Resolve Type
      const { data: allTypes } = await supabase
        .from("product_types")
        .select("id, name, slug, code_prefix");
      const rawType = (allTypes ?? []).find(
        (t) => slugify(t.slug) === typeSlug || slugify(t.name) === typeSlug
      );

      if (!rawType) throw notFound();
      const type = {
        ...rawType,
        name: rawType.name.trim(),
        slug: slugify(rawType.slug || rawType.name),
      };

      // 2. Resolve Category if provided
      let category = null;
      if (categorySlug) {
        const { data: catsForType } = await supabase
          .from("categories")
          .select("id, name, slug, type_id")
          .eq("type_id", type.id);
        const rawCat = (catsForType ?? []).find(
          (c) =>
            normalizeCategorySlug(c.slug) === categorySlug ||
            normalizeCategorySlug(c.name) === categorySlug ||
            slugify(c.slug) === slugify(parts[1]) ||
            slugify(c.name) === slugify(parts[1])
        );
        if (!rawCat) throw notFound();
        category = {
          ...rawCat,
          name: rawCat.name.trim(),
          slug: normalizeCategorySlug(rawCat.slug || rawCat.name),
        };
      }

      // 3 & 4. Resolve Subcategory and Family Group based on parts length
      let subcategory = null;
      let family = null;

      if (category && parts.length === 3 && slug3) {
        // 3-part URL: /type/category/slug3
        // Check if slug3 is a Subcategory first
        const { data: subsForCatAll } = await supabase
          .from("subcategories")
          .select("id, name, slug, category_id")
          .eq("category_id", category.id);
        const rawSub = (subsForCatAll ?? []).find(
          (s) => slugify(s.slug) === slug3 || slugify(s.name) === slug3
        );

        if (rawSub) {
          subcategory = {
            ...rawSub,
            name: rawSub.name.trim(),
            slug: slugify(rawSub.slug || rawSub.name),
          };
        } else {
          // If not a subcategory, check if slug3 is a Family Group under this category's subcategories
          const subIds = (subsForCatAll || []).map((s) => s.id);
          if (subIds.length === 0) throw notFound();

          const { data: famsForCat } = await supabase
            .from("family_groups")
            .select("id, name, slug, subcategory_id, custom_ai_prompt_override")
            .in("subcategory_id", subIds);
          const matchingFams = (famsForCat ?? []).filter(
            (f) => slugify(f.slug) === slug3 || slugify(f.name) === slug3
          );
          if (matchingFams.length === 0) throw notFound();

          let rawFam = matchingFams[0];
          if (matchingFams.length > 1) {
            const { data: famProds } = await supabase
              .from("products")
              .select("family_id")
              .in("family_id", matchingFams.map((f) => f.id))
              .eq("processing_state", "completed")
              .eq("status", "published")
              .eq("hidden", false)
              .is("deleted_at", null);
            const populatedFamIds = new Set((famProds ?? []).map((p: any) => p.family_id));
            rawFam = matchingFams.find((f) => populatedFamIds.has(f.id)) || matchingFams[0];
          }

          family = {
            ...rawFam,
            name: rawFam.name.trim(),
            slug: slugify(rawFam.slug || rawFam.name),
          };
          if (rawFam.subcategory_id) {
            const parentSub = (subsForCatAll ?? []).find((s) => s.id === rawFam.subcategory_id);
            if (parentSub) {
              subcategory = {
                ...parentSub,
                name: parentSub.name.trim(),
                slug: slugify(parentSub.slug || parentSub.name),
              };
            }
          }
        }
      } else if (category && parts.length === 4 && slug3 && slug4) {
        // 4-part URL: /type/category/subcategory/family
        const { data: subsForCatAll } = await supabase
          .from("subcategories")
          .select("id, name, slug, category_id")
          .eq("category_id", category.id);
        const rawSub = (subsForCatAll ?? []).find(
          (s) => slugify(s.slug) === slug3 || slugify(s.name) === slug3
        );

        if (!rawSub) throw notFound();
        subcategory = {
          ...rawSub,
          name: rawSub.name.trim(),
          slug: slugify(rawSub.slug || rawSub.name),
        };

        const { data: famsForSub } = await supabase
          .from("family_groups")
          .select("id, name, slug, subcategory_id, custom_ai_prompt_override")
          .eq("subcategory_id", subcategory.id);
        const rawFam = (famsForSub ?? []).find(
          (f) => slugify(f.slug) === slug4 || slugify(f.name) === slug4
        );

        if (!rawFam) throw notFound();
        family = {
          ...rawFam,
          name: rawFam.name.trim(),
          slug: slugify(rawFam.slug || rawFam.name),
        };
      }

      // Redirect legacy/malformed category or hierarchy URLs (e.g. /tiles/ceramics-tiles -> /tiles/ceramics) with HTTP 301
      const canonicalSegments = [type.slug];
      if (category) canonicalSegments.push(category.slug);
      if (subcategory) canonicalSegments.push(subcategory.slug);
      if (family) canonicalSegments.push(family.slug);
      const canonicalSplat = canonicalSegments.join("/");
      const requestedSplat = rawParts.join("/");
      if (requestedSplat !== canonicalSplat) {
        const base = (origin || getProductionOrigin()).replace(/\/+$/, "");
        throw redirect({
          href: `${base}/${canonicalSplat}`,
          statusCode: 301,
        });
      }

      // 5. Fetch Products
      let productsQuery = supabase
        .from("products")
        .select("id, slug, name, code, price, brand, image_url, generated_studio_image, generated_installed_image, short_description, color, material, finish, alt_text, type_id, category_id, subcategory_id, family_id")
        .eq("processing_state", "completed")
        .eq("status", "published")
        .eq("hidden", false)
        .is("deleted_at", null);

      if (family) {
        productsQuery = productsQuery.eq("family_id", family.id);
      } else if (subcategory) {
        productsQuery = productsQuery.eq("subcategory_id", subcategory.id);
      } else if (category) {
        productsQuery = productsQuery.eq("category_id", category.id);
      } else {
        productsQuery = productsQuery.eq("type_id", type.id);
      }

      const { data: products } = await productsQuery.order("created_at", { ascending: false });
      const activeProducts = products ?? [];
      const activeCatIds = new Set(activeProducts.map((p: any) => p.category_id).filter(Boolean));
      const activeSubIds = new Set(activeProducts.map((p: any) => p.subcategory_id).filter(Boolean));
      const activeFamIds = new Set(activeProducts.map((p: any) => p.family_id).filter(Boolean));

      // 6. Fetch Child taxonomy nodes (filtered to populated nodes with >= 1 published product)
      let childCategories: any[] = [];
      let childSubcategories: any[] = [];
      let childFamilies: any[] = [];

      if (!category) {
        const { data } = await supabase
          .from("categories")
          .select("id, name, slug")
          .eq("type_id", type.id)
          .order("name");
        childCategories = (data ?? [])
          .filter((c: any) => activeCatIds.has(c.id))
          .map((c: any) => ({
            ...c,
            name: c.name.trim(),
            slug: normalizeCategorySlug(c.slug || c.name),
          }));
      } else if (!subcategory) {
        const { data: subs } = await supabase
          .from("subcategories")
          .select("id, name, slug")
          .eq("category_id", category.id)
          .order("name");
        const allMappedSubs = (subs ?? []).map((s: any) => ({
          ...s,
          name: s.name.trim(),
          slug: slugify(s.slug || s.name),
        }));
        const subSlugById = new Map(allMappedSubs.map((s: any) => [s.id, s.slug]));
        childSubcategories = allMappedSubs.filter((s: any) => activeSubIds.has(s.id));

        const subIds = childSubcategories.map((s: any) => s.id);
        if (subIds.length > 0) {
          const { data: fams } = await supabase
            .from("family_groups")
            .select("id, name, slug, subcategory_id")
            .in("subcategory_id", subIds)
            .order("name");
          childFamilies = (fams ?? [])
            .filter((f: any) => activeFamIds.has(f.id) && subSlugById.has(f.subcategory_id))
            .map((f: any) => ({
              ...f,
              name: f.name.trim(),
              slug: slugify(f.slug || f.name),
              subcategory_slug: subSlugById.get(f.subcategory_id),
            }));
        }
      } else if (!family) {
        const { data: fams } = await supabase
          .from("family_groups")
          .select("id, name, slug, subcategory_id")
          .eq("subcategory_id", subcategory.id)
          .order("name");
        childFamilies = (fams ?? [])
          .filter((f: any) => activeFamIds.has(f.id))
          .map((f: any) => ({
            ...f,
            name: f.name.trim(),
            slug: slugify(f.slug || f.name),
            subcategory_slug: subcategory.slug,
          }));
      }

      return {
        type,
        category,
        subcategory,
        family,
        products: activeProducts,
        childCategories,
        childSubcategories,
        childFamilies,
        origin,
      };
    },
  });


const formatNaira = (value: number) =>
  new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(value);

function buildLocalSeoDescription(nodeName: string, level: string, products: any[]) {
  const label = level === "family" ? "collection" : level;
  const prices = (products ?? []).map((p: any) => Number(p.price)).filter((p: number) => Number.isFinite(p) && p > 0);
  const minPrice = prices.length ? Math.min(...prices) : null;
  const maxPrice = prices.length ? Math.max(...prices) : null;
  const priceText = minPrice === null
    ? "Request current prices and a tailored quotation"
    : minPrice === maxPrice
      ? `Listed prices from ${formatNaira(minPrice)}`
      : `Listed prices from ${formatNaira(minPrice)} to ${formatNaira(maxPrice)}`;
  return `Explore ${nodeName} ${label} at SOLIDAS in Abuja, FCT, Nigeria. Compare available products, materials and specifications. ${priceText}; confirm current stock, final pricing and nationwide delivery with our team.`;
}

export const Route = createFileRoute("/$")({
  loader: async ({ context, params }) => {
    const origin = typeof window !== "undefined" ? window.location.origin : getProductionOrigin();
    const data = await context.queryClient.ensureQueryData(hierarchyQuery((params as any)._splat ?? "", origin));
    return data;
  },
  head: ({ loaderData }: any): any => {
    if (!loaderData) return {};
    const { type, category, subcategory, family } = loaderData;
    const origin = loaderData.origin || getProductionOrigin();

    // One dynamic local SEO pattern covers product type, category, subcategory and family pages.
    const nodeName = family?.name || subcategory?.name || category?.name || type.name;
    const level = family ? "family" : subcategory ? "subcategory" : category ? "category" : "product type";
    const seoNodeName = category?.name === "Ceramics Tiles" ? "Ceramic Tiles" : nodeName;
    const title = type && !category
      ? `${type.name} (Abuja, FCT) | SOLIDAS`
      : category && !subcategory
        ? `${seoNodeName} (Abuja, FCT) | SOLIDAS`
        : `${nodeName} | Products - SOLIDAS`;
    const description = buildLocalSeoDescription(nodeName, level, loaderData.products);

    const firstImage = loaderData.products[0]?.generated_studio_image || loaderData.products[0]?.image_url || "";
    const metaImageUrl = firstImage ? publicImageUrl(firstImage) : "";
    const canonical = `${origin}/${type.slug}` + 
      (category ? `/${category.slug}` : "") + 
      (subcategory ? `/${subcategory.slug}` : "") + 
      (family ? `/${family.slug}` : "");
    const isEmptyTaxonomy = !loaderData.products || loaderData.products.length === 0;

    return {
      meta: [
        { title },
        { name: "description", content: description },
        ...(isEmptyTaxonomy ? [{ name: "robots", content: "noindex, follow" }] : []),
        { property: "og:type", content: "website" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:image", content: metaImageUrl },
        { property: "og:url", content: canonical },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: metaImageUrl },
      ],
      links: isEmptyTaxonomy ? [] : [
        { rel: "canonical", href: canonical },
      ],
    };
  },
  component: HierarchyLandingPage,
});

function HierarchyLandingPage() {
  const params = Route.useParams();
  const { data } = useSuspenseQuery(hierarchyQuery((params as any)._splat, ""));
  const { type, category, subcategory, family, products, childCategories, childSubcategories, childFamilies } = data;
  const origin = data.origin || getProductionOrigin();
  const headingName = category?.name === "Ceramics Tiles" ? "Ceramic Tiles" : (family?.name || subcategory?.name || category?.name || type.name);
  const mainHeading = !category
    ? `${type.name} (Abuja, FCT)`
    : category && !subcategory
      ? `${headingName} (Abuja, FCT)`
      : (family?.name || subcategory?.name || category?.name || type.name);

  // Build visual breadcrumbs array
  const breadcrumbs = [
    { label: "Home", path: "/" },
    { label: type.name, path: `/${type.slug}` },
  ];
  if (category) {
    breadcrumbs.push({ label: category.name, path: `/${type.slug}/${category.slug}` });
  }
  if (subcategory) {
    breadcrumbs.push({ label: subcategory.name, path: `/${type.slug}/${category.slug}/${subcategory.slug}` });
  }
  if (family) {
    const parentPath = subcategory
      ? `/${type.slug}/${category.slug}/${subcategory.slug}`
      : `/${type.slug}/${category.slug}`;
    breadcrumbs.push({ label: family.name, path: `${parentPath}/${family.slug}` });
  }

  // Schema BreadcrumbList
  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": breadcrumbs.map((b, i) => ({
      "@type": "ListItem",
      "position": i + 1,
      "name": b.label,
      "item": b.path.startsWith("/") ? `${origin}${b.path}` : b.path,
    })),
  };

  // Derive unique colors and finishes in this collection
  const colors = Array.from(new Set(products.map((p) => p.color).filter(Boolean)));
  const finishes = Array.from(new Set(products.map((p) => p.finish).filter(Boolean)));

  return (
    <AppShell>
      {/* Dynamic Schema Injection */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
      />
      <div className="container-app pt-4">
        {/* Breadcrumb Trail */}
        <nav className="flex items-center gap-1.5 overflow-x-auto pb-2 text-[10px] uppercase tracking-wider text-muted-foreground">
          {breadcrumbs.map((b, index) => (
            <span key={index} className="flex items-center gap-1.5 shrink-0">
              {index > 0 && <span className="text-muted-foreground/40">/</span>}
              {index === breadcrumbs.length - 1 ? (
                <span className="font-semibold text-foreground">{b.label}</span>
              ) : (
                <Link to={b.path} className="hover:text-primary transition">
                  {b.label}
                </Link>
              )}
            </span>
          ))}
        </nav>

        {/* Landing Page Header */}
        <div className="mt-5 border-b border-border pb-6">
          <div className="font-display text-xs uppercase tracking-[0.2em] text-accent flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5" />
            {type.name} {category && `· ${category.name}`}
          </div>
          <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
            {mainHeading}
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {buildLocalSeoDescription(
              family?.name || subcategory?.name || category?.name || type.name,
              family ? "family" : subcategory ? "subcategory" : category ? "category" : "product type",
              products
            )}
          </p>
        </div>

        {/* Child Taxonomy Navigation */}
        {(childCategories.length > 0 || childSubcategories.length > 0 || childFamilies.length > 0) && (
          <div className="mt-6">
            <h2 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Explore Collections & Filters
            </h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {childCategories.map((c) => (
                <Link
                  key={c.id}
                  to={`/${type.slug}/${c.slug}`}
                  className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:border-primary hover:text-primary transition shrink-0"
                >
                  {c.name}
                </Link>
              ))}
              {childSubcategories.map((s) => (
                <Link
                  key={s.id}
                  to={`/${type.slug}/${category.slug}/${s.slug}`}
                  className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:border-primary hover:text-primary transition shrink-0"
                >
                  {s.name}
                </Link>
              ))}
              {childFamilies.map((f) => {
                const subSlug = subcategory?.slug || f.subcategory_slug;
                const parentPath = subSlug
                  ? `/${type.slug}/${category.slug}/${subSlug}`
                  : `/${type.slug}/${category.slug}`;
                return (
                  <Link
                    key={f.id}
                    to={`${parentPath}/${f.slug}`}
                    className="rounded-full border border-border bg-accent/10 px-3.5 py-1.5 text-xs font-medium text-primary hover:bg-accent/25 transition shrink-0"
                  >
                    {f.name} Collection
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        {/* Collection details for Family Groups */}
        {family && (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {colors.length > 0 && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Available Colours
                </h3>
                <p className="mt-1 text-sm font-medium text-foreground">
                  {colors.join(" · ")}
                </p>
              </div>
            )}
            {finishes.length > 0 && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Available Finishes
                </h3>
                <p className="mt-1 text-sm font-medium text-foreground">
                  {finishes.join(" · ")}
                </p>
              </div>
            )}
            <div className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Specifications
              </h3>
              <p className="mt-1 text-sm font-medium text-foreground">
                Abuja Stock · Premium Import
              </p>
            </div>
          </div>
        )}

        {/* Products Grid */}
        <div className="mt-8">
          <div className="flex items-baseline justify-between border-b border-border pb-3">
            <h2 className="font-display text-lg font-semibold text-foreground">
              Products ({products.length})
            </h2>
            <span className="text-xs text-muted-foreground">
              Showing premium matching assets
            </span>
          </div>

          {products.length === 0 ? (
            <div className="mt-10 rounded-xl border border-dashed border-border p-12 text-center bg-card/40">
              <p className="text-sm text-muted-foreground">
                No active products in this catalog level yet.
              </p>
              <Link
                to="/"
                className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
              >
                Go to Home Catalogue <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {products.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
