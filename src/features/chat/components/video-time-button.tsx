import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { formatTranscriptTimestamp } from "@/lib/transcripts/shared"
import type { AnswerVideo } from "../lib/answer-times"
import { seekPageVideo, VideoError } from "../lib/seek-video"

const useSeek = (video: AnswerVideo, seconds: number) => {
  const { t } = useTranslation()
  const { toast } = useToast()
  return {
    label: t("media.seek", {
      time: formatTranscriptTimestamp(seconds * 1000)
    }),
    seek: () =>
      void seekPageVideo(video, seconds).catch((error: unknown) =>
        toast({
          title: t(
            error instanceof VideoError ? error.message : "media.seekError"
          ),
          variant: "destructive"
        })
      )
  }
}

/** A time in an answer, which plays the video from there. */
export const VideoTime = ({
  video,
  seconds,
  text
}: {
  video: AnswerVideo
  seconds: number
  text: string
}) => {
  const { label, seek } = useSeek(video, seconds)
  return (
    <button
      type="button"
      className="cursor-pointer rounded-control font-medium text-app-primary tabular-nums hover:underline"
      aria-label={label}
      title={label}
      onClick={seek}>
      {text}
    </button>
  )
}

export const VideoTimeButton = ({
  video,
  seconds
}: {
  video: AnswerVideo
  seconds: number
}) => {
  const { label, seek } = useSeek(video, seconds)
  return (
    <Button size="sm" variant="outline" onClick={seek}>
      {label}
    </Button>
  )
}
