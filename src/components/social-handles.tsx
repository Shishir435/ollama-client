import { useTranslation } from "react-i18next"
import { SocialLinkButton } from "@/components/social-link-button"
import { SOCIAL_LINKS } from "@/lib/constants-ui"

export const SocialHandles = () => {
  const { t } = useTranslation()
  return (
    <nav aria-label={t("common.social.title")} className="flex flex-wrap gap-2">
      {/* The project and issue links are already named in Guides. */}
      {SOCIAL_LINKS.filter(
        ({ id }) => id !== "github" && id !== "bug_report"
      ).map(({ id, labelKey, href, icon }) => (
        <SocialLinkButton
          key={id}
          href={href}
          buttonVariant="ghost"
          icon={icon}
          iconSize={16}
          label={t(labelKey)}
        />
      ))}
    </nav>
  )
}
